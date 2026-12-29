// The optional "awake" notification, run through Ellivien PulseTap's real
// code (test/fixtures/pulsetap/pulsetap-common.cjs, unchanged) with a fake
// web-push, a fake Azure and a fake clock. Nothing is sent or billed.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fakeWorker, STORE_ENV } from './helpers/fake-worker.mjs';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const control = require('../netlify/functions/_escape-pod/finetune-control.cjs');
const watch = require('../netlify/functions/_escape-pod/finetune-watch.cjs');
const { handleFinetune } = require('../netlify/functions/_escape-pod/finetune-handler.cjs');
const { createPass } = require('../netlify/functions/_escape-pod/auth.cjs');

// ── PulseTap's real file, with a fake web-push ─────────────────────────────

const pushed = [];
let pushAnswer = () => ({ statusCode: 201 });
const fakeWebPush = {
  setVapidDetails() {},
  async sendNotification(subscription, body, options) {
    pushed.push({ endpoint: subscription.endpoint, notice: JSON.parse(body), options });
    const answer = pushAnswer(subscription);
    if (answer.statusCode >= 400) throw Object.assign(new Error(`HTTP ${answer.statusCode}`), { statusCode: answer.statusCode });
    return answer;
  }
};
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'web-push') return fakeWebPush;
  return originalLoad.call(this, request, ...rest);
};
const pulsetap = require('./fixtures/pulsetap/pulsetap-common.cjs');

// PulseTap reads its keys from the portal's own settings (process.env), as
// it does on a real portal.
const savedKeys = { public: process.env.PULSETAP_VAPID_PUBLIC_KEY, private: process.env.PULSETAP_VAPID_PRIVATE_KEY };
process.env.PULSETAP_VAPID_PUBLIC_KEY = 'test-public';
process.env.PULSETAP_VAPID_PRIVATE_KEY = 'test-private';

// PulseTap's own local store (it uses it when the host is localhost) lives
// in one file; keep whatever was there before.
const LOCAL_STORE = '/tmp/ellivien-pulsetap-store.json';
const before = existsSync(LOCAL_STORE) ? readFileSync(LOCAL_STORE, 'utf8') : null;
after(() => {
  Module._load = originalLoad;
  for (const [name, value] of [['PULSETAP_VAPID_PUBLIC_KEY', savedKeys.public], ['PULSETAP_VAPID_PRIVATE_KEY', savedKeys.private]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (before === null) {
    if (existsSync(LOCAL_STORE)) unlinkSync(LOCAL_STORE);
  } else writeFileSync(LOCAL_STORE, before);
});
const EVENT_HOST = { 'x-escape-pod-pass': '', host: 'localhost:8888' };

const phone = (id) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: `key-${id}`, auth: `auth-${id}` } });
async function subscribe(...ids) {
  const store = pulsetap.getPulseTapStore({ headers: { host: 'localhost:8888' } });
  await pulsetap.deletePulseTapSubscription(store);
  for (const id of ids) await pulsetap.savePulseTapSubscription(store, phone(id));
  return store;
}

// ── A portal with the switch and PulseTap set up ───────────────────────────

const SECRET = 'test-session-secret';
const MINUTE = 60 * 1000;
const ENV = {
  AUTH_SESSION_SECRET: SECRET,
  ESCAPE_POD_ENGINE: 'finetune',
  ...STORE_ENV,
  FINETUNE_TENANT_ID: 't',
  FINETUNE_CLIENT_ID: 'c',
  FINETUNE_CLIENT_SECRET: 's',
  FINETUNE_SUBSCRIPTION_ID: 'sub',
  FINETUNE_RESOURCE_GROUP: 'rg',
  FINETUNE_ACCOUNT: 'acct',
  FINETUNE_MODEL: 'gpt-4o-2024-08-06.ft-test',
  AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example',
  AZURE_FINETUNE_API_KEY: 'test-finetune-key',
  AZURE_FINETUNE_DEPLOYMENT: 'companion-ft',
  PULSETAP_VAPID_PUBLIC_KEY: 'test-public',
  PULSETAP_VAPID_PRIVATE_KEY: 'test-private',
  PULSETAP_COMPANION_NAME: 'Robin'
};

function setup({ readyAfterProbes = 3, env = ENV } = {}) {
  const worker = fakeWorker();
  const clock = { t: Date.parse('2026-11-26T15:00:00Z') };
  let deployment = null;
  let probes = 0;
  const probeBodies = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const azureFetcher = async (url, init = {}) => {
    if (url.startsWith('https://login.microsoftonline.com/')) return json(200, { access_token: 'tok' });
    const method = init.method || 'GET';
    if (method === 'PUT') deployment = 'Creating';
    if (method === 'DELETE') deployment = null;
    if (method === 'GET') return deployment ? json(200, { properties: { provisioningState: deployment } }) : json(404, {});
    return json(200, {});
  };
  // The fine-tune itself: "not found" while waking, then it answers.
  const fetcher = async (url, init) => {
    probes += 1;
    probeBodies.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return probes > readyAfterProbes ? json(200, { choices: [{ message: { content: '.' } }] }) : json(404, { error: { code: 'DeploymentNotFound' } });
  };
  const wait = async (ms) => {
    clock.t += ms;
  };
  const deps = { env, azureFetcher, storeFetcher: worker.fetcher, now: () => clock.t };
  return { worker, clock, deps, fetcher, wait, probeBodies, probes: () => probes, setDeployment: (v) => (deployment = v) };
}

const pass = (env = ENV, ttl = 60000, now = Date.now()) => createPass(watch.PASS_SCOPE, ttl, env, now);
const event = (token) => ({ httpMethod: 'POST', headers: { ...EVENT_HOST, 'x-escape-pod-pass': token } });
const run = (s, token = pass(), extra = {}) => watch.runWatch(event(token), { ...s.deps, fetcher: s.fetcher, wait: s.wait, pulsetap, ...extra });

// ── Starting the watcher ───────────────────────────────────────────────────

test('waking starts the watcher on the same site, with a short-lived pass', async () => {
  const s = setup();
  const started = [];
  const signIn = (() => {
    const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
    return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
  })();
  const request = new Request('https://my-portal.example/.netlify/functions/escape-pod-finetune', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signIn}`, host: 'my-portal.example' },
    body: JSON.stringify({ action: 'wake' })
  });
  const response = await handleFinetune(request, { ...s.deps, pulsetap, watchFetcher: async (url, init) => started.push({ url, init }) });
  assert.equal((await response.json()).state, 'waking');
  assert.equal(started.length, 1);
  assert.equal(started[0].url, 'https://my-portal.example/.netlify/functions/escape-pod-finetune-watch-background');
  const token = started[0].init.headers['x-escape-pod-pass'];
  assert.ok(token);
  const result = JSON.parse((await run(s, token)).body);
  assert.equal(result.result, 'ready', 'the watcher accepts the pass it was given');
});

test('without PulseTap (no file, or no keys) the watcher isn’t started and nothing changes', async () => {
  const s = setup();
  const started = [];
  const noKeys = { ...ENV, PULSETAP_VAPID_PRIVATE_KEY: '' };
  assert.equal(await watch.startWatcher(new Request('https://p.example/x'), { env: noKeys, pulsetap, watchFetcher: async () => started.push(1) }), false);
  // The Pod's own folder has no pulsetap-common.cjs next to it.
  assert.equal(watch.pulseTapReady(ENV), false);
  assert.equal(await watch.startWatcher(new Request('https://p.example/x'), { env: ENV, watchFetcher: async () => started.push(1) }), false);
  assert.equal(started.length, 0);
  const result = JSON.parse((await watch.runWatch(event(pass()), { ...s.deps, fetcher: s.fetcher, wait: s.wait })).body);
  assert.equal(result.result, 'no-pulsetap');
  assert.equal(s.probes(), 0);
});

test('the watcher refuses a missing, wrong, expired or sign-in pass, and sends nothing', async () => {
  pushed.length = 0;
  await subscribe('phone');
  const s = setup();
  await control.wake(s.deps);
  const signInScoped = createPass('companion-portal', 60000, ENV);
  for (const token of ['', 'nonsense', pass(ENV, 60000, Date.now() - 10 * MINUTE), pass({ ...ENV, AUTH_SESSION_SECRET: 'other' }), signInScoped]) {
    const answer = await run(s, token);
    assert.equal(answer.statusCode, 401);
  }
  assert.equal(s.probes(), 0);
  assert.equal(pushed.length, 0);
});

// ── Waiting, and the notification ──────────────────────────────────────────

test('once the fine-tune answers, every subscribed device gets "<name> is awake" through PulseTap', async () => {
  pushed.length = 0;
  await subscribe('phone', 'laptop');
  const s = setup({ readyAfterProbes: 3 });
  await control.wake(s.deps);
  const result = JSON.parse((await run(s)).body);
  assert.deepEqual(result, { result: 'ready', notified: true });
  assert.equal(s.probes(), 4, 'checked every 15 seconds until it answered');
  assert.equal(pushed.length, 2);
  const { notice, options } = pushed[0];
  assert.equal(notice.title, 'Robin is awake');
  assert.equal(notice.body, 'Ready to talk · 29 min left');
  assert.equal(notice.url, '/');
  assert.equal(notice.tag, 'escape-pod-finetune-ready');
  assert.equal(notice.icon, '/assets/pulsetap-icon-512.png', 'PulseTap’s own icon');
  assert.deepEqual(notice.data, { kind: 'escape-pod-finetune-ready' });
  assert.deepEqual(options, { TTL: 3600, urgency: 'high' }, 'PulseTap’s own sending options');
  assert.equal((await control.getStatus(s.deps)).state, 'awake');
});

test('the test message is one token, sent straight to the fine-tune', async () => {
  await subscribe('phone');
  const s = setup({ readyAfterProbes: 0 });
  await control.wake(s.deps);
  await run(s);
  assert.deepEqual(s.probeBodies[0], {
    url: 'https://finetune-region.example/openai/deployments/companion-ft/chat/completions?api-version=2024-10-21',
    headers: { 'Content-Type': 'application/json', 'api-key': 'test-finetune-key' },
    body: { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }
  });
});

test('without PulseTap’s companion name, the title says "The fine-tune is awake"', async () => {
  pushed.length = 0;
  await subscribe('phone');
  const env = { ...ENV, PULSETAP_COMPANION_NAME: '' };
  const s = setup({ readyAfterProbes: 0, env });
  await control.wake(s.deps);
  await run(s, pass(env), { env });
  assert.equal(pushed[0].notice.title, 'The fine-tune is awake');
});

test('nothing is sent when the portal was open and visible in the last 45 seconds', async () => {
  pushed.length = 0;
  await subscribe('phone');
  const s = setup({ readyAfterProbes: 2 });
  await control.wake(s.deps);
  await control.getStatus({ ...s.deps, visible: true }); // the pill checking in
  const result = JSON.parse((await run(s)).body);
  assert.deepEqual(result, { result: 'ready', notified: false });
  assert.equal(pushed.length, 0);
});

test('an expired subscription (410) is removed the way PulseTap removes it; others stay', async () => {
  pushed.length = 0;
  const store = await subscribe('phone', 'old-tablet');
  pushAnswer = (subscription) => (subscription.endpoint.endsWith('old-tablet') ? { statusCode: 410 } : { statusCode: 201 });
  try {
    const s = setup({ readyAfterProbes: 0 });
    await control.wake(s.deps);
    await run(s);
  } finally {
    pushAnswer = () => ({ statusCode: 201 });
  }
  const left = await pulsetap.getPulseTapSubscriptions(store);
  assert.deepEqual(left.map((sub) => sub.endpoint), ['https://fcm.googleapis.com/fcm/send/phone']);
});

test('a chat that already got an answer counts: no test message needed', async () => {
  pushed.length = 0;
  await subscribe('phone');
  const s = setup();
  await control.wake(s.deps);
  await control.markReady(s.deps);
  await run(s);
  assert.equal(s.probes(), 0);
  assert.equal(pushed.length, 1);
});

test('it stops if the fine-tune is put back to sleep, and gives up after 12 minutes', async () => {
  pushed.length = 0;
  await subscribe('phone');
  const asleep = setup({ readyAfterProbes: 99 });
  await control.wake(asleep.deps);
  let checks = 0;
  const sleepAfterTwo = async (ms) => {
    asleep.clock.t += ms;
    checks += 1;
    if (checks === 2) await control.sleep('manual', asleep.deps);
  };
  assert.deepEqual(JSON.parse((await run(asleep, pass(), { wait: sleepAfterTwo })).body), { result: 'asleep' });

  const slow = setup({ readyAfterProbes: 999 });
  await control.wake(slow.deps);
  assert.deepEqual(JSON.parse((await run(slow)).body), { result: 'timeout' });
  assert.equal(slow.probes(), 48, '12 minutes of checks every 15 seconds');
  assert.equal(pushed.length, 0);
});

test('a failure inside the watcher still answers 200, so Netlify doesn’t retry it', async () => {
  const s = setup();
  s.deps.storeFetcher = async () => {
    throw new Error('store down');
  };
  const answer = await run(s);
  assert.equal(answer.statusCode, 200);
  assert.deepEqual(JSON.parse(answer.body), { result: 'failed' });
});

test('the PulseTap pieces the Pod uses are all in Ellivien’s current file', () => {
  for (const name of ['getPulseTapStore', 'getPulseTapSubscriptions', 'sendPulseTapNotification', 'deletePulseTapSubscription']) {
    assert.equal(typeof pulsetap[name], 'function', name);
  }
});

test('the background function is in PulseTap’s style and named as a background function', async () => {
  const fn = await import('../netlify/functions/escape-pod-finetune-watch-background.mjs');
  assert.equal(typeof fn.handler, 'function');
  assert.equal(fn.default, undefined, 'a handler, not a default export, so PulseTap’s store opens its own way');
  assert.match(watch.WATCH_FUNCTION, /-background$/);
});

test('the link to PulseTap is written out in full, so Netlify packages PulseTap with the watcher', () => {
  const source = readFileSync(new URL('../netlify/functions/_escape-pod/finetune-watch.cjs', import.meta.url), 'utf8');
  assert.match(source, /require\('\.\.\/pulsetap-common\.cjs'\)/);
  assert.doesNotMatch(source, /require\(PULSETAP_FILE\)|existsSync/);
  // An .mjs file is packaged by esbuild (or Netlify's tracer), which allow a
  // missing file inside try/catch; the default .js packager would fail the
  // deploy on portals without PulseTap.
  assert.ok(existsSync(new URL('../netlify/functions/escape-pod-finetune-watch-background.mjs', import.meta.url)));
  assert.ok(!existsSync(new URL('../netlify/functions/escape-pod-finetune-watch-background.js', import.meta.url)));
});

test('without PulseTap in the portal, the watcher finds nothing and stays quiet', () => {
  const env = { AUTH_SESSION_SECRET: 'test-secret', PULSETAP_VAPID_PUBLIC_KEY: 'x', PULSETAP_VAPID_PRIVATE_KEY: 'y' };
  assert.equal(watch.pulseTapReady(env), false);
});

test('a GPT-4.1 fine-tune on free hosting gets "Ready to talk" with no minutes', async () => {
  assert.equal(watch.readyNotice(null, ENV).body, 'Ready to talk');
  assert.equal(watch.readyNotice(0, ENV).body, 'Ready to talk · 0 min left');
  const s = setup({ readyAfterProbes: 0, env: { ...ENV, FINETUNE_MODEL: 'gpt-4.1-2025-04-14.ft-test' } });
  await control.wake(s.deps);
  const told = [];
  const result = await control.watchUntilReady({ ...s.deps, probe: async () => true, notify: async (m) => told.push(m), wait: s.wait });
  assert.deepEqual(result, { result: 'ready', notified: true });
  assert.deepEqual(told, [null]);
});
