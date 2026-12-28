// Fine-tune switch tests. Azure is a fake that only pretends to create and
// delete deployments, the store is a fake Worker, and the clock is fake, so
// nothing real is created, nothing is billed and no minutes actually pass.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { fakeWorker, STORE_ENV } from './helpers/fake-worker.mjs';

const require = createRequire(import.meta.url);
const control = require('../netlify/functions/_escape-pod/finetune-control.cjs');
const { handleFinetune, runScheduledCheck } = require('../netlify/functions/_escape-pod/finetune-handler.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');

const MINUTE = 60 * 1000;
const SECRET = 'test-session-secret';
// Made-up Azure names; nothing here is a real resource.
const SWITCH = {
  FINETUNE_TENANT_ID: 'test-tenant',
  FINETUNE_CLIENT_ID: 'test-client',
  FINETUNE_CLIENT_SECRET: 'test-client-secret',
  FINETUNE_SUBSCRIPTION_ID: 'test-subscription',
  FINETUNE_RESOURCE_GROUP: 'test-group',
  FINETUNE_ACCOUNT: 'test-account',
  FINETUNE_MODEL: 'gpt-4o-2024-08-06.ft-test-model',
  AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example',
  AZURE_FINETUNE_API_KEY: 'test-finetune-key',
  AZURE_FINETUNE_DEPLOYMENT: 'companion-ft'
};
const ENV = { AUTH_SESSION_SECRET: SECRET, ESCAPE_POD_ENGINE: 'finetune', ...STORE_ENV, ...SWITCH };

// A fake Azure: the sign-in and the deployment API. Nothing leaves the test.
function fakeAzure({ failCreate = false, failDelete = false, signInFails = false } = {}) {
  const calls = [];
  let deployment = null; // null = no deployment (asleep)
  const respond = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body, headers: init.headers });
    if (url.startsWith('https://login.microsoftonline.com/')) {
      return signInFails ? respond(401, { error: 'invalid_client' }) : respond(200, { access_token: 'fake-azure-token' });
    }
    if (url.startsWith('https://management.azure.com/')) {
      if (init.headers?.Authorization !== 'Bearer fake-azure-token') return respond(401, {});
      if (method === 'GET') return deployment ? respond(200, { properties: { provisioningState: deployment } }) : respond(404, {});
      if (method === 'PUT') {
        if (failCreate) return respond(400, { error: { code: 'InsufficientQuota', message: 'Not enough quota.' } });
        deployment = 'Creating';
        return respond(201, { properties: { provisioningState: 'Creating' } });
      }
      if (method === 'DELETE') {
        if (failDelete) return respond(500, {});
        deployment = null;
        return respond(200, {});
      }
    }
    throw new Error(`Unexpected request to ${url}`);
  };
  return {
    fetcher,
    calls,
    exists: () => deployment !== null,
    setState: (value) => {
      deployment = value;
    },
    armCalls: (method) => calls.filter((c) => c.url.startsWith('https://management.azure.com/') && (!method || c.method === method))
  };
}

function setup({ env = ENV, start = '2026-11-22T15:00:00Z', azure = {} } = {}) {
  const worker = fakeWorker();
  const fakeAz = fakeAzure(azure);
  const clock = { t: Date.parse(start) };
  const deps = { env, azureFetcher: fakeAz.fetcher, storeFetcher: worker.fetcher, now: () => clock.t };
  const advance = (minutes) => {
    clock.t += minutes * MINUTE;
  };
  return { worker, azure: fakeAz, clock, deps, advance };
}

// ── Settings ───────────────────────────────────────────────────────────────

test('nothing personal is built in: every Azure name is a setting, and missing ones are named', () => {
  const config = control.controlConfig({ AUTH_SESSION_SECRET: SECRET, ...STORE_ENV });
  assert.equal(config.configured, false);
  assert.deepEqual(config.missing, [
    'FINETUNE_TENANT_ID',
    'FINETUNE_CLIENT_ID',
    'FINETUNE_CLIENT_SECRET',
    'FINETUNE_SUBSCRIPTION_ID',
    'FINETUNE_RESOURCE_GROUP',
    'FINETUNE_ACCOUNT',
    'FINETUNE_MODEL'
  ]);
  assert.equal(config.raiPolicy, '');
  assert.equal(config.deployment, 'escape-pod-finetune', 'only the deployment name has a default');
});

test('the resource name comes from the endpoint unless FINETUNE_ACCOUNT is set; an address it can’t read still asks for it', () => {
  const base = { ...ENV, FINETUNE_ACCOUNT: '' };
  const read = control.controlConfig({ ...base, AZURE_FINETUNE_ENDPOINT: 'https://my-finetune.openai.azure.com' });
  assert.equal(read.account, 'my-finetune');
  assert.equal(read.missing.includes('FINETUNE_ACCOUNT'), false);
  const own = control.controlConfig({ ...base, AZURE_FINETUNE_ENDPOINT: 'https://my-finetune.openai.azure.com', FINETUNE_ACCOUNT: 'other-name' });
  assert.equal(own.account, 'other-name');
  const unreadable = control.controlConfig({ ...base, AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example' });
  assert.equal(unreadable.missing.includes('FINETUNE_ACCOUNT'), true);
});

test('defaults: 30 a day, up to 60, sleep after 10 quiet minutes, UTC days', () => {
  const config = control.controlConfig(ENV);
  assert.equal(config.configured, true);
  assert.deepEqual(
    [config.dailyMinutes, config.maxMinutes, config.idleMinutes, config.timeZone, config.sku, config.capacity, config.modelVersion],
    [30, 60, 10, 'UTC', 'GlobalStandard', 8, '1']
  );
});

test('timer settings and time zone can be changed; a wrong time zone falls back to UTC with a warning', () => {
  const config = control.controlConfig({
    ...ENV,
    FINETUNE_DAILY_MINUTES: '20',
    FINETUNE_MAX_MINUTES: '45',
    FINETUNE_IDLE_MINUTES: '5',
    FINETUNE_TIME_ZONE: 'America/Denver'
  });
  assert.deepEqual([config.dailyMinutes, config.maxMinutes, config.idleMinutes, config.timeZone], [20, 45, 5, 'America/Denver']);
  const wrong = control.controlConfig({ ...ENV, FINETUNE_TIME_ZONE: 'Mars/Olympus' });
  assert.equal(wrong.timeZone, 'UTC');
  assert.match(wrong.timeZoneWarning, /Mars\/Olympus/);
});

test('the basic portal can’t use the switch', async () => {
  const { deps } = setup({ env: { ...STORE_ENV, ...SWITCH } });
  assert.equal(control.controlConfig(deps.env).configured, false);
  await assert.rejects(control.wake(deps), { code: 'finetune_needs_password', statusCode: 403 });
});

// ── Minutes ────────────────────────────────────────────────────────────────

test('minutes add up by day, never above the maximum', () => {
  const config = control.controlConfig(ENV);
  const state = { balance: 10, accruedOn: '2026-11-20' };
  control.accrue(state, Date.parse('2026-11-21T12:00:00Z'), config);
  assert.equal(state.balance, 40);
  control.accrue(state, Date.parse('2026-11-21T23:00:00Z'), config);
  assert.equal(state.balance, 40, 'the same day adds nothing');
  control.accrue(state, Date.parse('2026-11-25T01:00:00Z'), config);
  assert.equal(state.balance, 60, 'four days later, still capped at 60');
});

test('days follow the chosen time zone, including the night clocks change', () => {
  const config = control.controlConfig({ ...ENV, FINETUNE_TIME_ZONE: 'America/Denver' });
  // Daylight saving ends there at 2am on Sunday Nov 1, 2026: that day is 25 hours long.
  const state = { balance: 0, accruedOn: '2026-10-31' };
  control.accrue(state, Date.parse('2026-11-01T05:59:00Z'), config); // Oct 31, 11:59pm
  assert.equal(state.balance, 0);
  control.accrue(state, Date.parse('2026-11-01T06:01:00Z'), config); // Nov 1, 12:01am
  assert.equal(state.balance, 30);
  control.accrue(state, Date.parse('2026-11-02T06:30:00Z'), config); // still Nov 1, 11:30pm
  assert.equal(state.balance, 30);
  control.accrue(state, Date.parse('2026-11-02T07:01:00Z'), config); // Nov 2, 12:01am
  assert.equal(state.balance, 60);
});

test('waking needs at least 5 minutes; the refusal says when more arrive', async () => {
  const { deps, worker, azure } = setup();
  await worker.fetcher('https://sync.example/api/escape-pod/finetune', {
    method: 'PUT',
    headers: { Authorization: 'Bearer test-sync-token' },
    body: JSON.stringify({ value: { balance: 4, accruedOn: '2026-11-22', awake: null, history: [] } })
  });
  await assert.rejects(control.wake(deps), (error) => error.code === 'finetune_no_minutes' && /midnight \(UTC\)/.test(error.message));
  assert.equal(azure.armCalls('PUT').length, 0);
});

// ── Wake, sleep and the exact Azure requests ───────────────────────────────

test('wake asks Azure to create exactly the configured deployment', async () => {
  const { deps, azure } = setup({ env: { ...ENV, FINETUNE_RAI_POLICY: 'test-filter' } });
  const status = await control.wake(deps);
  assert.equal(status.state, 'waking');
  const token = azure.calls[0];
  assert.equal(token.url, 'https://login.microsoftonline.com/test-tenant/oauth2/v2.0/token');
  assert.equal(
    token.body,
    'grant_type=client_credentials&client_id=test-client&client_secret=test-client-secret&scope=https%3A%2F%2Fmanagement.azure.com%2F.default'
  );
  const put = azure.armCalls('PUT')[0];
  assert.equal(
    put.url,
    'https://management.azure.com/subscriptions/test-subscription/resourceGroups/test-group/providers/Microsoft.CognitiveServices/accounts/test-account/deployments/companion-ft?api-version=2024-10-01'
  );
  assert.deepEqual(JSON.parse(put.body), {
    sku: { name: 'GlobalStandard', capacity: 8 },
    properties: {
      model: { format: 'OpenAI', name: 'gpt-4o-2024-08-06.ft-test-model', version: '1' },
      raiPolicyName: 'test-filter'
    }
  });
});

test('without a content filter setting, none is sent', async () => {
  const { deps, azure } = setup();
  await control.wake(deps);
  assert.equal('raiPolicyName' in JSON.parse(azure.armCalls('PUT')[0].body).properties, false);
});

test('waking twice doesn’t create a second deployment', async () => {
  const { deps, azure } = setup();
  await control.wake(deps);
  const again = await control.wake(deps);
  assert.equal(azure.armCalls('PUT').length, 1);
  assert.equal(again.state, 'waking');
});

test('status goes asleep → waking → awake, with minutes counting from the wake request', async () => {
  const { deps, azure, advance } = setup();
  assert.equal((await control.getStatus(deps)).state, 'asleep');
  assert.equal((await control.getStatus(deps)).minutesAvailable, 30);
  await control.wake(deps);
  advance(3);
  assert.equal((await control.getStatus(deps)).state, 'waking');
  azure.setState('Succeeded');
  const awake = await control.getStatus(deps);
  assert.equal(awake.state, 'awake');
  assert.equal(awake.minutesLeft, 27);
  assert.equal(awake.sleepsInMinutes, 10);
});

test('a first real answer marks it awake even before Azure’s status catches up', async () => {
  const { deps } = setup();
  await control.wake(deps);
  await control.markReady(deps);
  assert.equal((await control.getStatus(deps)).state, 'awake');
});

test('sleep deletes the deployment and charges only the minutes used', async () => {
  const { deps, azure, advance, worker } = setup();
  await control.wake(deps);
  advance(12);
  const status = await control.sleep('manual', deps);
  assert.equal(status.state, 'asleep');
  assert.equal(status.minutesAvailable, 18);
  assert.equal(azure.exists(), false);
  assert.deepEqual(worker.read('finetune').history.at(-1), {
    startedAt: Date.parse('2026-11-22T15:00:00Z'),
    endedAt: Date.parse('2026-11-22T15:12:00Z'),
    minutes: 12,
    reason: 'manual'
  });
});

test('a resource name read from the endpoint that Azure can’t find: the wake error says to set FINETUNE_ACCOUNT', async () => {
  const env = { ...ENV, FINETUNE_ACCOUNT: '', AZURE_FINETUNE_ENDPOINT: 'https://my-finetune.openai.azure.com' };
  const { deps } = setup({ env });
  const real = deps.azureFetcher;
  const armUrls = [];
  deps.azureFetcher = async (url, init = {}) => {
    if (url.startsWith('https://management.azure.com/') && init.method === 'PUT') {
      armUrls.push(url);
      return new Response(JSON.stringify({ error: { code: 'ResourceNotFound', message: 'The Resource was not found' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    return real(url, init);
  };
  await assert.rejects(control.wake(deps), (error) =>
    error.code === 'finetune_wake_failed' &&
    /was not found\. The Pod read the resource name "my-finetune" from AZURE_FINETUNE_ENDPOINT; .*set FINETUNE_ACCOUNT/.test(error.message)
  );
  assert.match(armUrls[0], /\/accounts\/my-finetune\/deployments\/companion-ft\?/);
  const { deps: own } = setup({ env: { ...env, FINETUNE_ACCOUNT: 'set-by-hand' }, azure: { failCreate: true } });
  await assert.rejects(control.wake(own), (error) => !/FINETUNE_ACCOUNT/.test(error.message), 'no hint when it was set by hand');
});

test('a failed wake doesn’t eat your minutes', async () => {
  const { deps, azure } = setup({ azure: { failCreate: true } });
  await assert.rejects(control.wake(deps), (error) => error.code === 'finetune_wake_failed' && /Not enough quota/.test(error.message));
  const status = await control.getStatus(deps);
  assert.equal(status.state, 'asleep');
  assert.equal(status.minutesAvailable, 30);
  assert.equal(azure.exists(), false);
});

test('a failed sleep warns it may still be billing, and the check keeps trying', async () => {
  const { deps, advance } = setup({ azure: { failDelete: true } });
  await control.wake(deps);
  advance(2);
  await assert.rejects(control.sleep('manual', deps), (error) => error.code === 'finetune_sleep_failed' && /may still be billing/.test(error.message));
  assert.notEqual((await control.getStatus(deps)).state, 'asleep', 'still counted as awake, so it is never forgotten');
});

test('a wrong Azure login says which settings to check', async () => {
  const { deps } = setup({ azure: { signInFails: true } });
  await assert.rejects(control.wake(deps), (error) => error.code === 'finetune_azure_signin_failed' && /FINETUNE_TENANT_ID/.test(error.message));
});

// ── The every-minute check ─────────────────────────────────────────────────

test('it sleeps after 10 quiet minutes, and each message restarts the count', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  azure.setState('Succeeded');
  await control.markReady(deps);
  advance(8);
  await control.touch(deps); // a message at minute 8
  advance(9);
  assert.deepEqual(await control.tick(deps), { action: 'none' }, '9 quiet minutes: stays awake');
  advance(1);
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'idle' });
  assert.equal(azure.exists(), false);
});

test('it sleeps when the minutes run out, however busy the chat is', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  for (let minute = 0; minute < 30; minute += 5) {
    advance(5);
    await control.touch(deps);
  }
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'out-of-minutes' });
  assert.equal(azure.exists(), false);
  assert.equal((await control.getStatus(deps)).minutesAvailable, 0);
});

test('the warning shows when 5 minutes or fewer are left', async () => {
  const { deps, advance } = setup();
  await control.wake(deps);
  advance(24);
  await control.touch(deps);
  assert.equal((await control.getStatus(deps)).warn, false);
  advance(1);
  await control.touch(deps);
  assert.equal((await control.getStatus(deps)).warn, true);
});

test('while asleep, every 15 minutes it deletes a deployment the Pod doesn’t know about', async () => {
  const { deps, azure, advance } = setup();
  azure.setState('Succeeded'); // made by hand in Azure, or left by a lost state
  assert.deepEqual(await control.tick(deps), { action: 'deleted-stray' });
  assert.equal(azure.exists(), false);
  azure.setState('Succeeded');
  advance(10);
  assert.deepEqual(await control.tick(deps), { action: 'none' }, 'not checked again until 15 minutes have passed');
  advance(5);
  assert.deepEqual(await control.tick(deps), { action: 'deleted-stray' });
});

test('the check never wakes anything', async () => {
  const { deps, azure, advance } = setup();
  for (let i = 0; i < 40; i += 1) {
    advance(1);
    await control.tick(deps);
  }
  assert.equal(azure.armCalls('PUT').length, 0);
});

test('the check does nothing when the switch isn’t set up', async () => {
  const { deps, azure } = setup({ env: { ...STORE_ENV } });
  assert.deepEqual(await control.tick(deps), { action: 'not-configured' });
  assert.equal(azure.calls.length, 0);
});

test('a lost "awake" (deployment gone) is settled before a new wake', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  advance(4);
  azure.setState(null); // someone deleted it in Azure
  await control.wake(deps);
  assert.equal(azure.armCalls('PUT').length, 2);
  assert.equal((await control.getStatus(deps)).minutesLeft, 26);
});

// ── The route ──────────────────────────────────────────────────────────────

function token() {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
}
function call(method, body, { signedIn = true, query = '' } = {}) {
  return new Request(`https://portal.example/.netlify/functions/escape-pod-finetune${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', host: 'portal.example', ...(signedIn ? { Authorization: `Bearer ${token()}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
}

test('signed out: the switch can’t be read, woken or put to sleep', async () => {
  const { deps, azure } = setup();
  for (const request of [call('GET', undefined, { signedIn: false }), call('POST', { action: 'wake' }, { signedIn: false })]) {
    assert.equal((await handleFinetune(request, deps)).status, 401);
  }
  assert.equal(azure.calls.length, 0);
});

test('signed in: wake, status and sleep through the route', async () => {
  const { deps, azure } = setup();
  const woke = await handleFinetune(call('POST', { action: 'wake' }), deps);
  assert.equal(woke.status, 200);
  assert.equal((await woke.json()).state, 'waking');
  const status = await (await handleFinetune(call('GET'), deps)).json();
  assert.equal(status.state, 'waking');
  assert.equal(status.dailyMinutes, 30);
  const slept = await handleFinetune(call('POST', { action: 'sleep' }), deps);
  assert.equal((await slept.json()).state, 'asleep');
  assert.equal(azure.exists(), false);
});

test('the route explains refusals in plain words', async () => {
  const { deps } = setup({ env: { AUTH_SESSION_SECRET: SECRET, ...STORE_ENV } });
  const notSetUp = await handleFinetune(call('POST', { action: 'wake' }), deps);
  assert.equal(notSetUp.status, 503);
  assert.match((await notSetUp.json()).error, /FINETUNE_TENANT_ID/);
  const status = await (await handleFinetune(call('GET'), deps)).json();
  assert.equal(status.state, 'unavailable');
  assert.equal((await handleFinetune(call('POST', { action: 'nap' }), setup().deps)).status, 400);
});

test('?visible=1 notes the portal is open (for the optional ready notification)', async () => {
  const { deps, advance } = setup();
  await handleFinetune(call('GET', undefined, { query: '?visible=1' }), deps);
  assert.equal(await control.seenRecently(deps), true);
  advance(1);
  assert.equal(await control.seenRecently(deps), false);
});

test('an unreachable store is reported, never guessed', async () => {
  const { deps, worker } = setup();
  worker.setOffline(true);
  const response = await handleFinetune(call('POST', { action: 'wake' }), deps);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).errorCode, 'finetune_switch_error');
});

test('the scheduled function runs the check and reports what it did', async () => {
  const { deps, azure } = setup();
  azure.setState('Succeeded');
  const response = await runScheduledCheck(deps);
  assert.deepEqual(await response.json(), { action: 'deleted-stray' });
});

test('the Netlify function files are in place, the check scheduled every minute', async () => {
  const scheduled = await import('../netlify/functions/escape-pod-finetune-scheduled.mjs');
  assert.deepEqual(scheduled.config, { schedule: '* * * * *' });
  const route = await import('../netlify/functions/escape-pod-finetune.mjs');
  assert.equal(typeof route.default, 'function');
});

// ── Chatting with the fine-tune ────────────────────────────────────────────

const answer = () =>
  new Response('data: {"choices":[{"delta":{"content":"Hello!"}}]}\n\ndata: [DONE]\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' }
  });
function chat(deps, fetcher) {
  const request = new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example', Authorization: `Bearer ${token()}` },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }] })
  });
  return handleStream(request, {
    env: deps.env,
    fetcher,
    storeFetcher: deps.storeFetcher,
    azureFetcher: deps.azureFetcher,
    now: deps.now,
    pingMs: 20,
    deadlineMs: 500
  });
}

test('a message while asleep gets "asleep, tap Wake", and nothing is sent to Azure', async () => {
  const { deps } = setup();
  let sent = 0;
  const response = await chat(deps, async () => {
    sent += 1;
    return answer();
  });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.errorCode, 'finetune_asleep');
  assert.match(body.error, /Tap Wake/);
  assert.equal(sent, 0);
});

test('a message while it’s still waking up gets "still waking up"', async () => {
  const { deps } = setup();
  await control.wake(deps);
  const response = await chat(deps, async () =>
    new Response(JSON.stringify({ error: { code: 'DeploymentNotFound' } }), { status: 404 })
  );
  const text = await response.text();
  assert.match(text, /finetune_waking/);
});

test('a message while awake restarts the quiet timer, and the first answer marks it awake', async () => {
  const { deps, advance, worker } = setup();
  await control.wake(deps);
  advance(6);
  const response = await chat(deps, async () => answer());
  assert.match(await response.text(), /Hello!/);
  const state = worker.read('finetune');
  assert.equal(state.awake.lastUsedAt, deps.now());
  assert.equal(state.awake.readyAt, deps.now());
  assert.equal((await control.getStatus(deps)).state, 'awake');
});

test('without the switch set up, the fine-tune engine is used like a plain deployment', async () => {
  const env = { ESCAPE_POD_ENGINE: 'finetune', AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example', AZURE_FINETUNE_API_KEY: 'k', AZURE_FINETUNE_DEPLOYMENT: 'd' };
  const request = new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }] })
  });
  const response = await handleStream(request, { env, fetcher: async () => answer(), pingMs: 20, deadlineMs: 500 });
  assert.match(await response.text(), /Hello!/);
});

// ── Free hosting (GPT-4.1 on Azure's Developer deployment type) ────────────

// A made-up GPT-4.1 fine-tune; nothing here is a real model.
const FREE_ENV = { ...ENV, FINETUNE_MODEL: 'gpt-4.1-2025-04-14.ft-test-model' };
const HOUR = 60;

test('a GPT-4.1 fine-tune defaults to Developer (free hosting, 50K tokens a minute); anything else stays GlobalStandard', () => {
  for (const model of ['gpt-4.1-2025-04-14.ft-test', 'gpt-4.1-mini-2025-04-14.ft-test', 'GPT-4.1-nano-2025-04-14.ft-test']) {
    const config = control.controlConfig({ ...ENV, FINETUNE_MODEL: model });
    assert.deepEqual([config.sku, config.capacity, config.freeHosting], ['Developer', 50, true], model);
  }
  for (const model of ['gpt-4o-2024-08-06.ft-test', 'gpt-4o-mini-2024-07-18.ft-test', 'gpt-4.10-test', 'my-gpt-4.1']) {
    const config = control.controlConfig({ ...ENV, FINETUNE_MODEL: model });
    assert.deepEqual([config.sku, config.capacity, config.freeHosting], ['GlobalStandard', 8, false], model);
  }
});

test('FINETUNE_SKU and FINETUNE_CAPACITY still win, so free hosting follows the deployment type, never the name alone', () => {
  const standard = control.controlConfig({ ...FREE_ENV, FINETUNE_SKU: 'Standard' });
  assert.deepEqual([standard.sku, standard.capacity, standard.freeHosting], ['Standard', 8, false]);
  const own = control.controlConfig({ ...FREE_ENV, FINETUNE_CAPACITY: '20' });
  assert.deepEqual([own.sku, own.capacity], ['Developer', 20]);
  const set = control.controlConfig({ ...ENV, FINETUNE_SKU: 'developer' });
  assert.equal(set.freeHosting, true, 'any capitals');
});

test('free hosting: wake creates a Developer deployment even with no minutes, and the status shows no minutes', async () => {
  const { deps, azure, worker } = setup({ env: FREE_ENV });
  await control.getStatus({ ...deps, visible: true });
  worker.kv.set('escape-pod-finetune', JSON.stringify({ ...worker.read('finetune'), balance: 0 }));
  const asleep = await control.getStatus(deps);
  assert.deepEqual(asleep, { state: 'asleep', freeHosting: true, canWake: true, configured: true });
  const woken = await control.wake(deps);
  assert.equal(woken.state, 'waking');
  assert.equal(woken.minutesLeft, undefined);
  const body = JSON.parse(azure.armCalls('PUT')[0].body);
  assert.deepEqual(body.sku, { name: 'Developer', capacity: 50 });
  assert.equal(body.properties.model.name, 'gpt-4.1-2025-04-14.ft-test-model');
});

test('free hosting: it never sleeps when quiet or for minutes', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  for (let i = 0; i < 6; i += 1) {
    advance(HOUR);
    await control.tick(deps);
  }
  assert.equal(azure.armCalls('DELETE').length, 0);
  assert.equal((await control.getStatus(deps)).state, 'awake');
});

test('free hosting: when Azure removes it, the check rebuilds it within 5 minutes', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  advance(10);
  azure.setState(null); // Azure's 24-hour removal
  const actions = [];
  for (let i = 0; i < 5; i += 1) {
    advance(1);
    actions.push((await control.tick(deps)).action);
  }
  assert.deepEqual(actions.filter((a) => a !== 'none'), ['rebuilt']);
  assert.equal(azure.exists(), true);
  assert.equal(azure.armCalls('PUT').length, 2);
  const status = await control.getStatus(deps);
  assert.equal(status.state, 'waking');
  assert.equal(status.refreshing, undefined);
});

test('free hosting: it doesn’t check Azure during the first minutes of a wake', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  const before = azure.armCalls('GET').length;
  for (let i = 0; i < 10; i += 1) {
    advance(1);
    assert.equal((await control.tick(deps)).action, 'none');
  }
  assert.equal(azure.armCalls('GET').length, before);
});

test('free hosting: at 20 hours old it refreshes during 30 quiet minutes, never while it’s being used', async () => {
  const { deps, azure, advance, worker } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  advance(20 * HOUR - 10);
  await control.touch(deps); // a message 10 minutes before the 20 hours
  advance(10);
  assert.notEqual((await control.tick(deps)).action, 'refreshing', 'used 10 minutes ago');
  advance(20);
  const refresh = await control.tick(deps);
  assert.equal(refresh.action, 'refreshing');
  assert.equal(azure.exists(), false);
  const status = await control.getStatus(deps);
  assert.deepEqual([status.state, status.refreshing], ['waking', true]);
  advance(1);
  assert.equal((await control.tick(deps)).action, 'refreshed');
  assert.equal(azure.exists(), true);
  assert.equal(worker.read('finetune').awake.startedAt, deps.now(), 'the 24 hours start again');
  assert.equal(azure.armCalls('PUT').length, 2);
});

test('free hosting: a refresh waits while Azure is still deleting, then creates it', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  advance(21 * HOUR);
  assert.equal((await control.tick(deps)).action, 'refreshing');
  azure.setState('Deleting');
  advance(1);
  assert.equal((await control.tick(deps)).action, 'waiting');
  assert.equal(azure.armCalls('PUT').length, 1);
  azure.setState(null);
  advance(1);
  assert.equal((await control.tick(deps)).action, 'refreshed');
});

test('free hosting: a first answer during a refresh doesn’t mark it awake early', async () => {
  const { deps, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  advance(21 * HOUR);
  await control.tick(deps);
  await control.markReady(deps);
  assert.equal((await control.getStatus(deps)).refreshing, true);
});

test('free hosting: sleep still works, and while asleep the check removes a deployment the Pod doesn’t know about', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.sleep('manual', deps);
  assert.equal(azure.exists(), false);
  azure.setState('Succeeded');
  advance(16);
  assert.equal((await control.tick(deps)).action, 'deleted-stray');
  assert.equal(azure.exists(), false);
});

test('free hosting: a message while asleep wakes it and says it’s waking up', async () => {
  const { deps, azure } = setup({ env: FREE_ENV });
  let sent = 0;
  const response = await chat(deps, async () => {
    sent += 1;
    return answer();
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).errorCode, 'finetune_waking');
  assert.equal(sent, 0);
  assert.equal(azure.armCalls('PUT').length, 1);
  assert.equal((await control.getStatus(deps)).state, 'waking');
});

test('not free hosting: a message while asleep never wakes it', async () => {
  const { deps, azure } = setup({ env: { ...FREE_ENV, FINETUNE_SKU: 'GlobalStandard' } });
  const response = await chat(deps, async () => answer());
  assert.equal((await response.json()).errorCode, 'finetune_asleep');
  assert.equal(azure.armCalls('PUT').length, 0);
});

test('free hosting: a chat that finds the deployment gone gets it rebuilt on the next check', async () => {
  const { deps, azure, advance } = setup({ env: FREE_ENV });
  await control.wake(deps);
  await control.markReady(deps);
  advance(2);
  await control.tick(deps);
  azure.setState(null);
  advance(1);
  const response = await chat(deps, async () =>
    new Response(JSON.stringify({ error: { code: 'DeploymentNotFound' } }), { status: 404 })
  );
  assert.match(await response.text(), /finetune_waking/);
  advance(1);
  assert.equal((await control.tick(deps)).action, 'rebuilt');
  assert.equal(azure.exists(), true);
});

test('not free hosting: a missing deployment is never rebuilt by the check', async () => {
  const env = { ...ENV, FINETUNE_DAILY_MINUTES: '600', FINETUNE_MAX_MINUTES: '600', FINETUNE_IDLE_MINUTES: '600' };
  const { deps, azure, advance } = setup({ env });
  await control.wake(deps);
  await control.markReady(deps);
  azure.setState(null);
  for (let i = 0; i < 30; i += 1) {
    advance(1);
    await control.tick(deps);
  }
  assert.equal(azure.armCalls('PUT').length, 1);
});

test('a slow wake isn’t idle: still being created after the quiet minutes, it stays up', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  advance(11);
  const waking = await control.getStatus(deps);
  assert.equal(waking.state, 'waking');
  assert.equal(waking.sleepsInMinutes, 10, 'the quiet clock hasn’t started');
  assert.deepEqual(await control.tick(deps), { action: 'none' });
  assert.equal((await control.getStatus(deps)).state, 'waking');
  // Azure finishes at 14 minutes; the quiet minutes start then.
  advance(3);
  azure.setState('Succeeded');
  await control.tick(deps);
  advance(9);
  assert.deepEqual(await control.tick(deps), { action: 'none' });
  advance(1);
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'idle' });
});

test('the check notices a finished wake even with the portal closed', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  advance(6);
  azure.setState('Succeeded');
  await control.tick(deps);
  advance(10);
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'idle' }, '10 quiet minutes after it was ready');
});

test('a slow wake still uses minutes, and stops when they run out', async () => {
  const { deps, advance } = setup();
  await control.wake(deps);
  advance(30);
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'out-of-minutes' });
});

test('a wake Azure gives up on is put back to sleep, and the pill says so', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  advance(4);
  azure.setState('Failed');
  assert.deepEqual(await control.tick(deps), { action: 'slept', reason: 'wake-failed' });
  const status = await control.getStatus(deps);
  assert.equal(status.state, 'asleep');
  assert.equal(status.wakeFailed, true);
  assert.equal(status.minutesAvailable, 26, 'only the minutes it was waking');
  advance(31);
  assert.equal((await control.getStatus(deps)).wakeFailed, undefined, 'the note goes after half an hour');
});

test('the pill shows Azure’s failed wake', async () => {
  const { deps, azure, advance } = setup();
  await control.wake(deps);
  advance(2);
  azure.setState('Canceled');
  const status = await control.getStatus(deps);
  assert.equal(status.state, 'asleep');
  assert.equal(status.wakeFailed, true);
});
