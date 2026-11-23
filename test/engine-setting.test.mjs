// Saved engine choice tests: the Worker route, the store client, the
// setting rules and the escape-pod-engine route. Everything is fake: a Map
// stands in for Cloudflare's store, and no request leaves the test.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const store = require('../netlify/functions/_escape-pod/state-store.cjs');
const setting = require('../netlify/functions/_escape-pod/engine-setting.cjs');
const { handleEngine } = require('../netlify/functions/_escape-pod/engine-handler.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');

// ── A fake of the Ellivien Worker with the Escape Pod route merged in ──────

const ROUTE_FILE = new URL('../integrations/ellivien-portal/cloudflare-worker-escape-pod-route.txt', import.meta.url);
const routeText = readFileSync(ROUTE_FILE, 'utf8');
const routeBlock = routeText.split('--- merge from here ---')[1].split('--- merge to here ---')[0];
// The same shape as the Ellivien Worker's jsonResponse(body, status).
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const runRoute = new AsyncFunction('url', 'request', 'env', 'jsonResponse', `${routeBlock}\nreturn null;`);

const SYNC_TOKEN = 'test-sync-token';
function fakeWorker() {
  const kv = new Map();
  const log = [];
  const env = {
    PORTAL_STORAGE: {
      get: async (key) => (kv.has(key) ? kv.get(key) : null),
      put: async (key, value) => {
        kv.set(key, value);
      }
    }
  };
  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  // Like the Ellivien Worker: every /api/ path needs the sync token first.
  const fetcher = async (url, init = {}) => {
    const request = new Request(url, init);
    log.push({ method: request.method, path: new URL(url).pathname });
    if (request.headers.get('authorization') !== `Bearer ${SYNC_TOKEN}`) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const answer = await runRoute(new URL(url), request, env, jsonResponse);
    return answer || jsonResponse({ error: 'Not found' }, 404);
  };
  return { kv, log, fetcher };
}

const STORE = { CLOUDFLARE_SYNC_WORKER_URL: 'https://sync.example/', CLOUDFLARE_SYNC_TOKEN: SYNC_TOKEN };
const SECRET = 'test-session-secret';
const PROTECTED = { AUTH_SESSION_SECRET: SECRET, ...STORE };
const AZURE = {
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
const LOCAL = {
  LOCAL_MODEL_URL: 'https://home-computer.example',
  LOCAL_MODEL_NAME: 'test-local-model',
  LOCAL_MODEL_API_KEY: 'test-local-key'
};

function sessionToken(secret) {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}
function call(method, body, { token = sessionToken(SECRET), path = 'escape-pod-engine' } = {}) {
  return new Request(`https://portal.example/.netlify/functions/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', host: 'portal.example', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
}

beforeEach(() => setting.forgetLastKnownForTests());

// ── The Worker route ───────────────────────────────────────────────────────

test('the route answers {"value":null} before anything is saved, never "Not found"', async () => {
  const worker = fakeWorker();
  const response = await worker.fetcher('https://sync.example/api/escape-pod/engine', {
    headers: { Authorization: `Bearer ${SYNC_TOKEN}` }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { value: null });
});

test('the route saves and returns a value under its own key', async () => {
  const worker = fakeWorker();
  const headers = { Authorization: `Bearer ${SYNC_TOKEN}`, 'Content-Type': 'application/json' };
  const put = await worker.fetcher('https://sync.example/api/escape-pod/engine', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ value: { engine: 'azure' } })
  });
  assert.equal(put.status, 200);
  assert.equal(worker.kv.get('escape-pod-engine'), JSON.stringify({ engine: 'azure' }));
  const get = await worker.fetcher('https://sync.example/api/escape-pod/engine', { headers });
  assert.deepEqual(await get.json(), { value: { engine: 'azure' } });
});

test('the route refuses bad input and other names', async () => {
  const worker = fakeWorker();
  const headers = { Authorization: `Bearer ${SYNC_TOKEN}`, 'Content-Type': 'application/json' };
  const url = 'https://sync.example/api/escape-pod/engine';
  assert.equal((await worker.fetcher(url, { method: 'PUT', headers, body: '{oops' })).status, 400);
  assert.equal((await worker.fetcher(url, { method: 'PUT', headers, body: '{}' })).status, 400);
  assert.equal((await worker.fetcher(url, { method: 'PUT', headers, body: '[1]' })).status, 400);
  const big = JSON.stringify({ value: 'x'.repeat(20000) });
  assert.equal((await worker.fetcher(url, { method: 'PUT', headers, body: big })).status, 413);
  assert.equal((await worker.fetcher(url, { method: 'DELETE', headers })).status, 405);
  assert.equal((await worker.fetcher('https://sync.example/api/escape-pod/other', { headers })).status, 404);
  assert.equal(worker.kv.size, 0);
});

test('the route needs the sync token, like every /api/ path in the Worker', async () => {
  const worker = fakeWorker();
  const response = await worker.fetcher('https://sync.example/api/escape-pod/engine', {});
  assert.equal(response.status, 401);
});

// ── The store client ───────────────────────────────────────────────────────

test('the store client reads and writes through the Worker with the sync token', async () => {
  const worker = fakeWorker();
  assert.equal(await store.readState('engine', { env: STORE, fetcher: worker.fetcher }), null);
  await store.writeState('engine', { engine: 'local' }, { env: STORE, fetcher: worker.fetcher });
  assert.deepEqual(await store.readState('engine', { env: STORE, fetcher: worker.fetcher }), { engine: 'local' });
  assert.deepEqual(worker.log.map((entry) => entry.path), [
    '/api/escape-pod/engine',
    '/api/escape-pod/engine',
    '/api/escape-pod/engine'
  ]);
});

test('a Worker without the Escape Pod route merged is reported clearly', async () => {
  const fetcher = async () => new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  await assert.rejects(store.readState('engine', { env: STORE, fetcher }), /answered 404/);
  const oddAnswer = async () => new Response(JSON.stringify({ threads: {} }), { status: 200 });
  await assert.rejects(store.readState('engine', { env: STORE, fetcher: oddAnswer }), /Escape Pod route merged/);
});

// ── Who can switch, and what is used ───────────────────────────────────────

test('the basic portal uses the Netlify setting and cannot switch from the browser', async () => {
  const result = await setting.readEngineSetting({ ESCAPE_POD_ENGINE: 'azure', ...STORE });
  assert.deepEqual(result, { engine: 'azure', source: 'setting', canSwitch: false });
  await assert.rejects(setting.writeEngineSetting('local', { ...AZURE, ...LOCAL, ...STORE }), {
    code: 'engine_choice_needs_password',
    statusCode: 403
  });
});

test('a password portal without the sync settings explains what is missing', async () => {
  const env = { AUTH_SESSION_SECRET: SECRET, ESCAPE_POD_ENGINE: 'azure' };
  const result = await setting.readEngineSetting(env);
  assert.equal(result.engine, 'azure');
  assert.equal(result.canSwitch, false);
  assert.match(result.warning, /CLOUDFLARE_SYNC_WORKER_URL/);
  await assert.rejects(setting.writeEngineSetting('azure', { ...env, ...AZURE }), { code: 'engine_store_not_configured' });
});

test('until something is saved, the Netlify setting is the starting choice', async () => {
  const worker = fakeWorker();
  const result = await setting.readEngineSetting({ ...PROTECTED, ESCAPE_POD_ENGINE: 'local' }, { fetcher: worker.fetcher });
  assert.deepEqual(result, { engine: 'local', source: 'setting', canSwitch: true });
});

test('a saved choice wins over the Netlify setting', async () => {
  const worker = fakeWorker();
  const env = { ...PROTECTED, ...AZURE, ESCAPE_POD_ENGINE: 'openai' };
  await setting.writeEngineSetting('azure', env, { fetcher: worker.fetcher, now: () => Date.parse('2026-11-22T20:00:00Z') });
  const result = await setting.readEngineSetting(env, { fetcher: worker.fetcher });
  assert.deepEqual(result, { engine: 'azure', source: 'saved', updatedAt: '2026-11-22T20:00:00.000Z', canSwitch: true });
});

test('an engine that isn’t set up can’t be chosen, and nothing is saved', async () => {
  const worker = fakeWorker();
  await assert.rejects(setting.writeEngineSetting('finetune', PROTECTED, { fetcher: worker.fetcher }), {
    code: 'finetune_not_configured'
  });
  await assert.rejects(setting.writeEngineSetting('gpt-9', PROTECTED, { fetcher: worker.fetcher }), { code: 'invalid_engine' });
  assert.equal(worker.kv.size, 0);
});

test('if the store can’t be read, the last known choice is used, with a warning', async () => {
  const worker = fakeWorker();
  const env = { ...PROTECTED, ...LOCAL, ESCAPE_POD_ENGINE: 'openai' };
  await setting.writeEngineSetting('local', env, { fetcher: worker.fetcher });
  const offline = async () => {
    throw new Error('network down');
  };
  const result = await setting.readEngineSetting(env, { fetcher: offline });
  assert.equal(result.engine, 'local');
  assert.equal(result.source, 'last-known');
  assert.match(result.warning, /could not be read/);
});

test('with no last known choice, an unreadable store falls back to the Netlify setting', async () => {
  const offline = async () => {
    throw new Error('network down');
  };
  const result = await setting.readEngineSetting({ ...PROTECTED, ESCAPE_POD_ENGINE: 'azure' }, { fetcher: offline });
  assert.equal(result.engine, 'azure');
  assert.equal(result.source, 'setting');
  assert.ok(result.warning);
});

test('a save that fails says nothing was changed', async () => {
  const failing = async () => new Response('{}', { status: 500 });
  await assert.rejects(setting.writeEngineSetting('azure', { ...PROTECTED, ...AZURE }, { fetcher: failing }), {
    code: 'engine_save_failed',
    message: /Nothing was changed/
  });
});

// ── The escape-pod-engine route ────────────────────────────────────────────

test('signed out: the engine route refuses to read or change anything', async () => {
  const worker = fakeWorker();
  for (const request of [call('GET', undefined, { token: null }), call('POST', { engine: 'azure' }, { token: 'nonsense' })]) {
    const response = await handleEngine(request, { env: { ...PROTECTED, ...AZURE }, fetcher: worker.fetcher });
    assert.equal(response.status, 401);
  }
  assert.equal(worker.kv.size, 0);
});

test('signed in: the engine route shows the choice and what is set up, never a key', async () => {
  const worker = fakeWorker();
  const env = { ...PROTECTED, ...AZURE, OPENAI_API_KEY: 'test-openai-key' };
  const response = await handleEngine(call('GET'), { env, fetcher: worker.fetcher });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.engine, 'openai');
  assert.equal(body.canSwitch, true);
  assert.equal(body.engines.azure.configured, true);
  assert.deepEqual(body.engines.finetune.missing, ['AZURE_FINETUNE_ENDPOINT', 'AZURE_FINETUNE_API_KEY', 'AZURE_FINETUNE_DEPLOYMENT']);
  const text = JSON.stringify(body);
  for (const secret of ['test-azure-key', 'test-openai-key', SYNC_TOKEN, SECRET]) assert.doesNotMatch(text, new RegExp(secret));
});

test('signed in: switching engines saves for every device', async () => {
  const worker = fakeWorker();
  const env = { ...PROTECTED, ...AZURE };
  const saved = await handleEngine(call('POST', { engine: 'azure' }), { env, fetcher: worker.fetcher });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).engine, 'azure');
  setting.forgetLastKnownForTests(); // as if another device, or a fresh function, asks
  const again = await handleEngine(call('GET'), { env, fetcher: worker.fetcher });
  const body = await again.json();
  assert.equal(body.engine, 'azure');
  assert.equal(body.source, 'saved');
});

test('the engine route explains refusals in plain words', async () => {
  const worker = fakeWorker();
  const response = await handleEngine(call('POST', { engine: 'local' }), { env: PROTECTED, fetcher: worker.fetcher });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /LOCAL_MODEL_URL/);
  assert.equal((await handleEngine(call('PUT', {}), { env: PROTECTED })).status, 405);
});

test('the Netlify function file hands requests to the engine route', async () => {
  const module = await import('../netlify/functions/escape-pod-engine.mjs');
  assert.equal(typeof module.default, 'function');
});

// ── The stream route follows the saved choice ──────────────────────────────

test('the stream route uses the saved engine, and says where the choice came from', async () => {
  const worker = fakeWorker();
  const env = { ...PROTECTED, ...AZURE, ...LOCAL, ESCAPE_POD_ENGINE: 'azure' };
  await setting.writeEngineSetting('local', env, { fetcher: worker.fetcher });
  setting.forgetLastKnownForTests();
  const calls = [];
  const engineFetcher = async (url, init) => {
    calls.push(url);
    return new Response(
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  };
  const response = await handleStream(call('POST', { messages: [{ role: 'user', content: 'Hello' }] }, { path: 'escape-pod-stream' }), {
    env,
    fetcher: engineFetcher,
    storeFetcher: worker.fetcher,
    pingMs: 20,
    deadlineMs: 500
  });
  assert.equal(response.headers.get('x-escape-pod-engine'), 'local');
  assert.equal(response.headers.get('x-escape-pod-engine-source'), 'saved');
  await response.text();
  assert.match(calls[0], /home-computer\.example/);
});
