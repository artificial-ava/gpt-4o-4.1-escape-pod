// Engine router tests. Every provider here is fake: no keys, no network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const control = require('../netlify/functions/_escape-pod/finetune-control.cjs');
const engines = require('../netlify/functions/_escape-pod/engines.cjs');

// Made-up settings. Hosts use the reserved .example domain.
const AZURE = {
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example/',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
const BACKUP = {
  AZURE_OPENAI_BACKUP_ENDPOINT: 'https://other-region.example',
  AZURE_OPENAI_BACKUP_API_KEY: 'test-backup-key',
  AZURE_OPENAI_BACKUP_DEPLOYMENT: 'companion-4o-backup'
};
const FINETUNE = {
  AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example/openai/v1',
  AZURE_FINETUNE_API_KEY: 'test-finetune-key',
  AZURE_FINETUNE_DEPLOYMENT: 'companion-ft'
};
const LOCAL = {
  LOCAL_MODEL_URL: 'https://home-computer.example/',
  LOCAL_MODEL_NAME: 'test-local-model',
  LOCAL_MODEL_API_KEY: 'test-local-key'
};

const MESSAGES = [
  { role: 'system', content: 'You are a test companion.' },
  { role: 'user', content: 'Hello there' }
];

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (text = 'Hi!') =>
  json(200, { model: 'test-model', choices: [{ message: { role: 'assistant', content: text } }] });

// A fake provider: answers from a list (a Response, or an Error to throw),
// and records every call.
function fakeFetcher(answers) {
  const calls = [];
  const queue = [...answers];
  const fetcher = async (url, init, timeoutMs) => {
    calls.push({ url, init, timeoutMs, body: JSON.parse(init.body) });
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next || ok();
  };
  return { fetcher, calls };
}
const noWait = async () => {};

// ── Choosing an engine ─────────────────────────────────────────────────────

test('the configured engine defaults to OpenAI', () => {
  assert.equal(engines.configuredEngine({}), 'openai');
  assert.equal(engines.configuredEngine({ ESCAPE_POD_ENGINE: 'nonsense' }), 'openai');
  assert.equal(engines.configuredEngine({ ESCAPE_POD_ENGINE: ' Azure ' }), 'azure');
  assert.equal(engines.configuredEngine({ ESCAPE_POD_ENGINE: 'local' }), 'local');
});

test('OpenAI: the Responses address, a bearer key, no backup', () => {
  const target = engines.engineTarget('openai', { OPENAI_API_KEY: 'test-openai-key' });
  assert.equal(target.url, 'https://api.openai.com/v1/responses');
  assert.equal(target.protocol, 'responses');
  assert.equal(target.headers.Authorization, 'Bearer test-openai-key');
  assert.equal(target.backup, null);
});

test('OpenAI without a key names the missing setting', () => {
  assert.throws(
    () => engines.engineTarget('openai', {}),
    (error) => error.code === 'openai_not_configured' && /OPENAI_API_KEY/.test(error.message)
  );
});

test('OpenAI requests are built by the portal’s own openai-model-config.js', () => {
  const require2 = createRequire(import.meta.url);
  const portalConfig = require2('./fixtures/ellivien/openai-model-config.js');
  const target = engines.engineTarget('openai', { OPENAI_API_KEY: 'k' });
  const env = { OPENAI_API_KEY: 'k', OPENAI_MODEL: 'gpt-4o-2024-11-20' };
  const body = engines.requestBody(target, { messages: MESSAGES, reasoningEffort: 'high', verbosity: 'low' }, env, {
    buildResponseRequest: portalConfig.buildResponseRequest
  });
  // Exactly what the portal's own proxy would send for the same message.
  assert.deepEqual(body, portalConfig.buildResponseRequest({ messages: MESSAGES, reasoningEffort: 'high', verbosity: 'low' }, env));
  assert.equal(body.model, 'gpt-4o-2024-11-20');
  assert.equal(body.store, false);
});

test('OpenAI reasoning and verbosity choices pass through on models that use them', () => {
  const require2 = createRequire(import.meta.url);
  const portalConfig = require2('./fixtures/ellivien/openai-model-config.js');
  const target = engines.engineTarget('openai', { OPENAI_API_KEY: 'k' });
  const body = engines.requestBody(
    target,
    { messages: MESSAGES, reasoningEffort: 'high', verbosity: 'low' },
    { OPENAI_MODEL: 'gpt-5.5' },
    { buildResponseRequest: portalConfig.buildResponseRequest }
  );
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.deepEqual(body.text, { verbosity: 'low' });
});

test('without the portal’s openai-model-config.js, OpenAI streaming says so clearly', () => {
  const target = engines.engineTarget('openai', { OPENAI_API_KEY: 'k' });
  assert.throws(() => engines.requestBody(target, { messages: MESSAGES }, {}), { code: 'openai_config_missing' });
});

test('Azure and local requests are unaffected by OpenAI settings', () => {
  const target = engines.engineTarget('azure', AZURE);
  const body = engines.requestBody(target, { messages: MESSAGES, reasoningEffort: 'high', verbosity: 'low' }, {});
  assert.deepEqual(body, { messages: MESSAGES, max_tokens: 4000 });
});

test('an unknown engine is refused', () => {
  assert.throws(() => engines.engineTarget('gpt-9', {}), { code: 'unknown_engine', statusCode: 400 });
});

// ── Missing settings ───────────────────────────────────────────────────────

test('each engine names exactly the settings that are missing', () => {
  assert.throws(
    () => engines.engineTarget('azure', { AZURE_OPENAI_ENDPOINT: 'https://x.example' }),
    (error) =>
      error.code === 'azure_not_configured' &&
      error.statusCode === 503 &&
      /AZURE_OPENAI_API_KEY, AZURE_OPENAI_DEPLOYMENT/.test(error.message)
  );
  assert.throws(
    () => engines.engineTarget('finetune', {}),
    (error) =>
      error.code === 'finetune_not_configured' &&
      /missing AZURE_FINETUNE_ENDPOINT, AZURE_FINETUNE_API_KEY\)/.test(error.message)
  );
  assert.throws(
    () => engines.engineTarget('local', { LOCAL_MODEL_URL: 'https://x.example' }),
    (error) =>
      error.code === 'local_not_configured' &&
      /LOCAL_MODEL_NAME, LOCAL_MODEL_API_KEY/.test(error.message)
  );
});

test('the fine-tune’s deployment name: escape-pod-finetune unless set, and the same one the switch uses', () => {
  const env = { AZURE_FINETUNE_ENDPOINT: 'https://x.example', AZURE_FINETUNE_API_KEY: 'k' };
  const config = engines.finetuneConfig(env);
  assert.equal(config.deployment, 'escape-pod-finetune');
  assert.equal(config.configured, true);
  assert.equal(control.controlConfig(env).deployment, 'escape-pod-finetune');
  const own = { ...env, AZURE_FINETUNE_DEPLOYMENT: 'my-ft' };
  assert.equal(engines.finetuneConfig(own).deployment, 'my-ft');
  assert.equal(control.controlConfig(own).deployment, 'my-ft');
  assert.equal(engines.azureConfig({ AZURE_OPENAI_ENDPOINT: 'https://x.example', AZURE_OPENAI_API_KEY: 'k' }).deployment, '', 'Azure itself still needs its deployment named');
});

test('the resource name is read from each Azure address style; anything else gives none', () => {
  const cases = [
    ['https://my-finetune.openai.azure.com', 'my-finetune'],
    ['https://my-finetune.openai.azure.com/openai/v1/', 'my-finetune'],
    ['https://My-FT.cognitiveservices.azure.com/', 'my-ft'],
    ['https://ft-project.services.ai.azure.com', 'ft-project'],
    ['https://finetune-region.example', ''],
    ['https://a.b.openai.azure.com', ''],
    ['not a url', ''],
    ['', '']
  ];
  for (const [endpoint, account] of cases) assert.equal(engines.accountFromEndpoint(endpoint), account, endpoint);
});

test('a switched-off local model says so', () => {
  for (const value of ['false', 'off', '0', 'no', 'OFF']) {
    assert.throws(() => engines.engineTarget('local', { ...LOCAL, LOCAL_MODEL_ENABLED: value }), {
      code: 'local_disabled'
    });
  }
});

test('error messages never contain a key', () => {
  try {
    engines.engineTarget('azure', { AZURE_OPENAI_API_KEY: 'secret-value-123' });
    assert.fail('should have thrown');
  } catch (error) {
    assert.doesNotMatch(JSON.stringify(engines.errorBody(error)), /secret-value-123/);
  }
});

// ── Building requests ──────────────────────────────────────────────────────

test('Azure: right address, its own key header, unsupported fields removed', () => {
  const target = engines.engineTarget('azure', AZURE);
  assert.equal(
    target.url,
    'https://main-region.example/openai/deployments/companion-4o/chat/completions?api-version=2024-10-21'
  );
  assert.equal(target.headers['api-key'], 'test-azure-key');
  assert.equal(target.headers.Authorization, undefined);
  const body = target.prepareBody({
    ...engines.chatBody(MESSAGES, {}),
    model: 'x',
    store: false,
    prompt_cache_key: 'k',
    prompt_cache_retention: '24h'
  });
  assert.deepEqual(body, { messages: MESSAGES, max_tokens: 4000 });
});

test('Azure API version can be set, and the fine-tune can have its own', () => {
  const azure = engines.engineTarget('azure', { ...AZURE, AZURE_OPENAI_API_VERSION: '2025-01-01' });
  assert.match(azure.url, /api-version=2025-01-01$/);
  const shared = engines.engineTarget('finetune', { ...FINETUNE, AZURE_OPENAI_API_VERSION: '2025-01-01' });
  assert.match(shared.url, /api-version=2025-01-01$/);
  const own = engines.engineTarget('finetune', {
    ...FINETUNE,
    AZURE_OPENAI_API_VERSION: '2025-01-01',
    AZURE_FINETUNE_API_VERSION: '2025-02-02'
  });
  assert.match(own.url, /api-version=2025-02-02$/);
});

test('an Azure endpoint copied with /openai/v1 on the end still works', () => {
  const target = engines.engineTarget('finetune', FINETUNE);
  assert.equal(
    target.url,
    'https://finetune-region.example/openai/deployments/companion-ft/chat/completions?api-version=2024-10-21'
  );
  assert.equal(target.engine, 'finetune');
  assert.equal(target.backup, null);
});

test('the backup is used only when fully set up', () => {
  assert.equal(engines.engineTarget('azure', AZURE).backup, null);
  assert.equal(
    engines.engineTarget('azure', { ...AZURE, AZURE_OPENAI_BACKUP_ENDPOINT: 'https://x.example' }).backup,
    null
  );
  const backup = engines.engineTarget('azure', { ...AZURE, ...BACKUP }).backup;
  assert.equal(backup.route, 'backup');
  assert.match(backup.url, /^https:\/\/other-region\.example\/openai\/deployments\/companion-4o-backup\//);
  assert.equal(backup.headers['api-key'], 'test-backup-key');
});

test('local: address normalised, bearer key, model name added', () => {
  for (const url of [
    'https://home-computer.example',
    'https://home-computer.example/',
    'https://home-computer.example/v1',
    'https://home-computer.example/v1/chat/completions'
  ]) {
    const target = engines.engineTarget('local', { ...LOCAL, LOCAL_MODEL_URL: url });
    assert.equal(target.url, 'https://home-computer.example/v1/chat/completions');
  }
  const target = engines.engineTarget('local', LOCAL);
  assert.equal(target.headers.Authorization, 'Bearer test-local-key');
  const body = target.prepareBody({ ...engines.chatBody(MESSAGES, {}), store: false });
  assert.deepEqual(body, { messages: MESSAGES, max_tokens: 4000, model: 'test-local-model' });
});

test('local temperature is sent only when set to a valid value', () => {
  const withTemp = engines.engineTarget('local', { ...LOCAL, LOCAL_MODEL_TEMPERATURE: '0.15' });
  assert.equal(withTemp.prepareBody({ messages: [] }).temperature, 0.15);
  for (const value of ['', '3', 'warm']) {
    const target = engines.engineTarget('local', { ...LOCAL, LOCAL_MODEL_TEMPERATURE: value });
    assert.equal('temperature' in target.prepareBody({ messages: [] }), false);
  }
});

test('reply length follows the setting, within safe limits', () => {
  assert.equal(engines.maxOutputTokens({}), 4000);
  assert.equal(engines.maxOutputTokens({ OPENAI_MAX_OUTPUT_TOKENS: '2000' }), 2000);
  assert.equal(
    engines.maxOutputTokens({ OPENAI_MAX_OUTPUT_TOKENS: '2000', ESCAPE_POD_MAX_OUTPUT_TOKENS: '3000' }),
    3000
  );
  assert.equal(engines.maxOutputTokens({ ESCAPE_POD_MAX_OUTPUT_TOKENS: '5' }), 64);
  assert.equal(engines.maxOutputTokens({ ESCAPE_POD_MAX_OUTPUT_TOKENS: '9999999' }), 128000);
});

test('messages must be an array', () => {
  assert.throws(() => engines.chatBody('hello', {}), { code: 'invalid_messages', statusCode: 400 });
});

// ── Sending: Azure ─────────────────────────────────────────────────────────

const body = engines.chatBody(MESSAGES, {});

test('Azure: a good answer is returned straight away', async () => {
  const { fetcher, calls } = fakeFetcher([ok()]);
  const result = await engines.sendChat(engines.engineTarget('azure', AZURE), body, { fetcher, wait: noWait });
  assert.equal(result.response.status, 200);
  assert.equal(result.target.route, 'primary');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { messages: MESSAGES, max_tokens: 4000 });
});

test('Azure: busy → wait → one more try', async () => {
  const waits = [];
  const { fetcher, calls } = fakeFetcher([json(429, {}), ok()]);
  const result = await engines.sendChat(engines.engineTarget('azure', AZURE), body, {
    fetcher,
    wait: async (ms) => waits.push(ms)
  });
  assert.equal(result.response.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [800]);
});

test('Azure: still failing → the backup answers', async () => {
  const { fetcher, calls } = fakeFetcher([json(503, {}), json(503, {}), ok()]);
  const result = await engines.sendChat(engines.engineTarget('azure', { ...AZURE, ...BACKUP }), body, {
    fetcher,
    wait: noWait
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.target.route, 'backup');
  assert.deepEqual(
    calls.map((call) => new URL(call.url).host),
    ['main-region.example', 'main-region.example', 'other-region.example']
  );
});

test('Azure: a timeout skips the second try and goes to the backup', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'AbortError' });
  const { fetcher, calls } = fakeFetcher([timeout, ok()]);
  const result = await engines.sendChat(engines.engineTarget('azure', { ...AZURE, ...BACKUP }), body, {
    fetcher,
    wait: noWait
  });
  assert.equal(result.target.route, 'backup');
  assert.equal(calls.length, 2);
});

test('Azure: with no backup, the last failure is returned, not hidden', async () => {
  const { fetcher, calls } = fakeFetcher([json(500, {}), json(502, { error: 'down' })]);
  const result = await engines.sendChat(engines.engineTarget('azure', AZURE), body, { fetcher, wait: noWait });
  assert.equal(result.response.status, 502);
  assert.equal(calls.length, 2);
});

test('Azure: a refusal that retrying can’t fix is returned at once', async () => {
  const { fetcher, calls } = fakeFetcher([json(400, { error: { code: 'content_filter' } })]);
  const result = await engines.sendChat(engines.engineTarget('azure', { ...AZURE, ...BACKUP }), body, {
    fetcher,
    wait: noWait
  });
  assert.equal(result.response.status, 400);
  assert.equal(calls.length, 1);
});

test('Azure: a network failure with nowhere else to go is passed on', async () => {
  const { fetcher } = fakeFetcher([new Error('offline'), new Error('offline')]);
  await assert.rejects(
    engines.sendChat(engines.engineTarget('azure', AZURE), body, { fetcher, wait: noWait }),
    /offline/
  );
});

test('every Azure try waits up to 30 seconds by default', async () => {
  const { fetcher, calls } = fakeFetcher([ok()]);
  await engines.sendChat(engines.engineTarget('azure', AZURE), body, { fetcher, wait: noWait });
  assert.equal(calls[0].timeoutMs, 30000);
});

// ── Sending: fine-tune ─────────────────────────────────────────────────────

test('fine-tune: one try only, never the Azure backup', async () => {
  const { fetcher, calls } = fakeFetcher([json(503, {})]);
  const result = await engines.sendChat(
    engines.engineTarget('finetune', { ...FINETUNE, ...AZURE, ...BACKUP }),
    body,
    { fetcher, wait: noWait }
  );
  assert.equal(result.response.status, 503);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /finetune-region\.example/);
});

test('fine-tune: "not there yet" answers mean it is still waking up', async () => {
  for (const answer of [
    json(404, { error: { code: 'DeploymentNotFound' } }),
    json(400, { error: { code: 'BadRequestForDependentService' } })
  ]) {
    const { fetcher } = fakeFetcher([answer]);
    const result = await engines.sendChat(engines.engineTarget('finetune', FINETUNE), body, { fetcher });
    assert.equal(result.response.status, 409);
    assert.equal((await result.response.json()).errorCode, 'finetune_waking');
  }
});

test('fine-tune: other 400s are passed on as they are', async () => {
  const { fetcher } = fakeFetcher([json(400, { error: { code: 'content_filter' } })]);
  const result = await engines.sendChat(engines.engineTarget('finetune', FINETUNE), body, { fetcher });
  assert.equal(result.response.status, 400);
  assert.equal((await result.response.json()).error.code, 'content_filter');
});

test('fine-tune: a good answer is reported, so the switch can mark it awake', async () => {
  let answered = 0;
  const { fetcher } = fakeFetcher([ok()]);
  await engines.sendChat(engines.engineTarget('finetune', FINETUNE), body, {
    fetcher,
    onFinetuneAnswered: () => {
      answered += 1;
    }
  });
  assert.equal(answered, 1);
});

// ── Sending: local ─────────────────────────────────────────────────────────

test('local: one try, up to 60 seconds', async () => {
  const { fetcher, calls } = fakeFetcher([ok()]);
  const result = await engines.sendChat(engines.engineTarget('local', LOCAL), body, { fetcher });
  assert.equal(result.response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timeoutMs, 60000);
});

test('local: no answer, or the tunnel’s own 502/503/504, means "isn’t answering"', async () => {
  for (const answer of [new Error('connection refused'), json(502, {}), json(503, {}), json(504, {})]) {
    const { fetcher, calls } = fakeFetcher([answer]);
    const result = await engines.sendChat(engines.engineTarget('local', LOCAL), body, { fetcher });
    assert.equal(result.response.status, 503);
    assert.equal((await result.response.json()).errorCode, 'local_unreachable');
    assert.equal(calls.length, 1);
  }
});

test('local: a Stop from the browser is not turned into "isn’t answering"', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = async () => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  };
  await assert.rejects(
    engines.sendChat(engines.engineTarget('local', LOCAL), body, { fetcher, signal: controller.signal }),
    /aborted/
  );
});

// ── Answers for the browser ────────────────────────────────────────────────

test('a provider rejecting the Pod’s own key never looks like a sign-in problem', () => {
  assert.equal(engines.clientStatus(401), 502);
  assert.equal(engines.clientStatus(403), 502);
  assert.equal(engines.clientStatus(429), 429);
  assert.equal(engines.clientStatus(undefined), 502);
});

test('local model errors are readable and never quote the request', () => {
  const text = engines.localErrorText({
    message: 'Failed to parse input; last read: "my private message"'
  });
  assert.equal(text, 'The local model turned the message down: Failed to parse input');
  assert.equal(engines.localErrorText({}), '');
});

test('status for the browser has no keys in it', () => {
  const status = engines.publicStatus({ ...AZURE, ...BACKUP, ...FINETUNE, ...LOCAL, OPENAI_API_KEY: 'test-openai-key' });
  const text = JSON.stringify(status);
  for (const secret of ['test-azure-key', 'test-backup-key', 'test-finetune-key', 'test-local-key', 'test-openai-key']) {
    assert.doesNotMatch(text, new RegExp(secret));
  }
  assert.equal(status.azure.host, 'main-region.example');
  assert.equal(status.azure.backup.configured, true);
  assert.equal(status.local.model, 'test-local-model');
  assert.equal(status.openai.configured, true);
});

test('metadata says which engine and route answered, without secrets', () => {
  const target = engines.engineTarget('azure', { ...AZURE, ...BACKUP });
  assert.deepEqual(engines.publicMetadata(target.backup, 'gpt-4o'), {
    engine: 'azure',
    route: 'backup',
    deployment: 'companion-4o-backup',
    model: 'gpt-4o'
  });
});
