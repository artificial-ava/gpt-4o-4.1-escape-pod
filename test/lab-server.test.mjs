// Server pieces for the Lab: its own engine per message, llama.cpp's speed
// numbers, "Check the local model", and missing settings named.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');
const { checkLocalModel } = require('../netlify/functions/_escape-pod/local-check.cjs');
const { handleLocalCheck } = require('../netlify/functions/_escape-pod/local-check-handler.cjs');
const engines = require('../netlify/functions/_escape-pod/engines.cjs');

const SECRET = 'test-session-secret';
const LOCAL = {
  LOCAL_MODEL_URL: 'https://local-model.example',
  LOCAL_MODEL_NAME: 'test-model',
  LOCAL_MODEL_API_KEY: 'test-local-key',
  LOCAL_MODEL_ENABLED: 'true'
};
const AZURE = {
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
// A Password + KV portal whose saved choice is Azure, with no store set up
// (so the setting decides).
const ENV = { AUTH_SESSION_SECRET: SECRET, ESCAPE_POD_ENGINE: 'azure', ...AZURE, ...LOCAL };

function token() {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
}
function ask(body, { signedIn = true, url = 'https://portal.example/.netlify/functions/escape-pod-stream', method = 'POST' } = {}) {
  return new Request(url, {
    method,
    headers: { 'Content-Type': 'application/json', host: 'portal.example', ...(signedIn ? { Authorization: `Bearer ${token()}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}
const sse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
const chunk = (data) => `data: ${JSON.stringify(data)}\n\n`;
const MESSAGES = [{ role: 'user', content: 'Hi' }];

function recorder(answer) {
  const calls = [];
  return {
    calls,
    fetcher: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return answer();
    }
  };
}
const words = () => sse(chunk({ model: 'test-model', choices: [{ delta: { content: 'Hello' } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');

test("the Lab's engine is used for that message only, when signed in", async () => {
  const { calls, fetcher } = recorder(words);
  const response = await handleStream(ask({ messages: MESSAGES, engine: 'local' }), { env: ENV, fetcher, pingMs: 20, deadlineMs: 2000 });
  assert.equal(response.headers.get('x-escape-pod-engine'), 'local');
  assert.equal(response.headers.get('x-escape-pod-engine-source'), 'lab');
  assert.match(await response.text(), /Hello/);
  assert.equal(calls[0].url, 'https://local-model.example/v1/chat/completions');
  assert.equal('engine' in calls[0].body, false, 'the engine name is not passed on to the model');
});

test('without an engine in the message, the saved choice is used as before', async () => {
  const { calls, fetcher } = recorder(words);
  const response = await handleStream(ask({ messages: MESSAGES }), { env: ENV, fetcher, pingMs: 20, deadlineMs: 2000 });
  await response.text();
  assert.equal(response.headers.get('x-escape-pod-engine'), 'azure');
  assert.match(calls[0].url, /main-region\.example/);
});

test("the Lab's engine choice is refused on a basic portal, signed out, or for an engine that isn't set up", async () => {
  const basic = { ESCAPE_POD_ENGINE: 'azure', ...AZURE, ...LOCAL };
  const refused = await handleStream(ask({ messages: MESSAGES, engine: 'local' }, { signedIn: false }), { env: basic, fetcher: async () => words() });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).errorCode, 'engine_choice_needs_password');

  const signedOut = await handleStream(ask({ messages: MESSAGES, engine: 'local' }, { signedIn: false }), { env: ENV, fetcher: async () => words() });
  assert.equal(signedOut.status, 401);

  const notSetUp = await handleStream(ask({ messages: MESSAGES, engine: 'finetune' }), { env: ENV, fetcher: async () => words() });
  assert.equal(notSetUp.status, 503);
  assert.match((await notSetUp.json()).error, /AZURE_FINETUNE/);

  const unknown = await handleStream(ask({ messages: MESSAGES, engine: 'gpt-4o-mini' }), { env: ENV, fetcher: async () => words() });
  assert.equal(unknown.status, 400, 'an engine name, never a model ID');
});

test("llama.cpp's own speed numbers come through with the finished reply", async () => {
  const timings = { cache_n: 3415, prompt_n: 847, prompt_ms: 3712.4, prompt_per_second: 228.1, predicted_n: 167, predicted_ms: 6203.9, predicted_per_second: 26.9 };
  const fetcher = async () =>
    sse(chunk({ choices: [{ delta: { content: 'Hi' } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }], timings }) + 'data: [DONE]\n\n');
  const text = await (await handleStream(ask({ messages: MESSAGES, engine: 'local' }), { env: ENV, fetcher, pingMs: 20, deadlineMs: 2000 })).text();
  const done = JSON.parse(text.split('event: done\ndata: ')[1].split('\n')[0]);
  assert.deepEqual(done.timings, { cache_n: 3415, prompt_n: 847, prompt_ms: 3712.4, predicted_n: 167, predicted_ms: 6203.9 });
});

test('a model server that sends no speed numbers sends none on', async () => {
  const text = await (await handleStream(ask({ messages: MESSAGES }), { env: ENV, fetcher: async () => words(), pingMs: 20, deadlineMs: 2000 })).text();
  assert.doesNotMatch(text, /timings/);
});

test('every engine that isn’t set up names its missing settings, OpenAI included', () => {
  const status = engines.publicStatus({});
  assert.deepEqual(status.openai.missing, ['OPENAI_API_KEY']);
  assert.ok(status.azure.missing.length > 0);
  assert.ok(status.finetune.missing.length > 0);
  assert.deepEqual(engines.publicStatus({ OPENAI_API_KEY: 'k' }).openai, { configured: true, missing: [] });
});

// ── Check the local model ──────────────────────────────────────────────────

const answer = (status, body, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const check = (fetcher, env = LOCAL) => checkLocalModel({ env, fetcher });
const states = (result) => result.steps.map((s) => s.state);

test('check: all working, with the loaded model named', async () => {
  let asked = null;
  const result = await check(async (url, init) => {
    asked = { url, init };
    return answer(200, { data: [{ id: 'gemma-4-26b-a4b-it' }] });
  });
  assert.equal(asked.url, 'https://local-model.example/v1/models');
  assert.equal(asked.init.headers.Authorization, 'Bearer test-local-key');
  assert.equal(result.ok, true);
  assert.deepEqual(states(result), ['ok', 'ok', 'ok']);
  assert.match(result.steps[2].detail, /gemma-4-26b-a4b-it/);
  assert.doesNotMatch(JSON.stringify(result), /test-local-key/, 'never returns the key');
});

test('check: no answer, wrong key, still loading, nothing behind the proxy, missing settings', async () => {
  const off = await check(async () => {
    throw new TypeError('fetch failed');
  });
  assert.deepEqual(states(off), ['fail', 'unknown', 'unknown']);
  assert.match(off.steps[0].detail, /asleep or offline/);

  const key = await check(async () => answer(401, { error: 'Unauthorized' }));
  assert.deepEqual(states(key), ['ok', 'fail', 'unknown']);
  assert.match(key.steps[1].detail, /LOCAL_MODEL_API_KEY/);

  const loading = await check(async () => answer(503, { error: { message: 'Loading model' } }));
  assert.deepEqual(states(loading), ['ok', 'ok', 'wait']);

  const behind = await check(async () => answer(502, ''));
  assert.deepEqual(states(behind), ['ok', 'unknown', 'fail']);

  const missing = await check(async () => answer(200, {}), { LOCAL_MODEL_URL: 'https://local-model.example' });
  assert.match(missing.steps[0].detail, /LOCAL_MODEL_API_KEY/);

  const off2 = await check(async () => answer(200, {}), { ...LOCAL, LOCAL_MODEL_ENABLED: 'false' });
  assert.match(off2.steps[0].detail, /turned off/);
});

test('check: wording is general, naming no one’s own setup', async () => {
  const all = [];
  for (const fetcher of [async () => answer(401, {}), async () => answer(502, ''), async () => { throw new Error('x'); }]) {
    all.push(JSON.stringify(await check(fetcher)));
  }
  const text = all.join(' ');
  assert.doesNotMatch(text, /brew services|EMMA_|the Mac\b/);
});

test('check route: signed-in only on a Password + KV portal', async () => {
  const url = 'https://portal.example/.netlify/functions/escape-pod-local-check';
  const out = await handleLocalCheck(ask(null, { signedIn: false, url, method: 'GET' }), { env: ENV, fetcher: async () => answer(200, {}) });
  assert.equal(out.status, 401);
  const ok = await handleLocalCheck(ask(null, { url, method: 'GET' }), { env: ENV, fetcher: async () => answer(200, { data: [{ id: 'm' }] }) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
  const post = await handleLocalCheck(ask({}, { url }), { env: ENV });
  assert.equal(post.status, 405);
});
