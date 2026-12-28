// Local-model warm-ups: the server route (it must end exactly where the next
// real message begins), the page (when it warms up, which window, letting a
// warm-up finish), the ↻ drop marker, and the wake-up ping while typing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const { handleWarmup } = require('../netlify/functions/_escape-pod/warmup-handler.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');
const { withMemFrags } = require('../netlify/functions/_escape-pod/memfrags.cjs');
const memfrags = require('./fixtures/memfrags/memory-fragment-utils.cjs');
const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');

const SECRET = 'test-session-secret';
const LOCAL = {
  LOCAL_MODEL_URL: 'https://local-model.example',
  LOCAL_MODEL_NAME: 'gemma-4-26b-a4b-it',
  LOCAL_MODEL_API_KEY: 'k',
  LOCAL_MODEL_ENABLED: 'true'
};
const AZURE = { AZURE_OPENAI_ENDPOINT: 'https://main-region.example', AZURE_OPENAI_API_KEY: 'k', AZURE_OPENAI_DEPLOYMENT: 'd' };
const ENV = { ESCAPE_POD_ENGINE: 'local', ...LOCAL, ...AZURE };
const plain = (value) => JSON.parse(JSON.stringify(value));
const time = (minute) => `The user’s device currently reports Friday, November 27, 2026 at 9:${minute} PM GMT+1 (Europe/Paris). It is night for the user. Treat this as the current local date and time when choosing time-sensitive wording. Do not mention it unless it is relevant.`;
const PROMPT = 'You are a warm companion.';
const LIBRARY = [{ category: 'People', triggers: ['Robin'], definition: 'Robin is the user’s oldest friend.' }];
const memfragsHooks = {
  async prepareMessages(messages, { engine, memfragsOff } = {}) {
    if (memfragsOff) return messages;
    return withMemFrags(messages, { engine, fragments: LIBRARY, memfrags });
  },
  memfrags: true
};

function token() {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
}
function post(path, body, { signedIn = true, headers = {} } = {}) {
  return new Request(`https://portal.example/.netlify/functions/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example', ...(signedIn ? { Authorization: `Bearer ${token()}` } : {}), ...headers },
    body: JSON.stringify(body)
  });
}
const sse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
const ONE_TOKEN = 'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n';

function recorder() {
  const bodies = [];
  return {
    bodies,
    fetcher: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return sse(ONE_TOKEN);
    }
  };
}

// A chat: a user and a reply each turn, with a fragment trigger early on.
function history(turns) {
  const out = [];
  for (let i = 1; i <= turns; i += 1) {
    out.push({ role: 'user', content: i === 2 ? 'How is Robin these days?' : `Message ${i}`, timestamp: `t${i}` });
    out.push({ role: 'assistant', content: `Reply ${i}`, timestamp: `r${i}` });
  }
  return out;
}

// ── The server route ───────────────────────────────────────────────────────

async function warmUp(messages, { env = ENV, hooks, body = {}, signedIn = true } = {}) {
  const rec = recorder();
  const response = await handleWarmup(post('escape-pod-local-warmup', { messages, ...body }, { signedIn }), { env, fetcher: rec.fetcher, hooks });
  return { response, result: response.status === 200 ? JSON.parse(await response.text()) : null, sent: rec.bodies[0] || null };
}

async function realMessage(messages, { env = ENV, hooks, body = {} } = {}) {
  const rec = recorder();
  const response = await handleStream(post('escape-pod-stream', { messages, ...body }), { env, fetcher: rec.fetcher, hooks, pingMs: 20, deadlineMs: 2000 });
  await response.text();
  return rec.bodies[0];
}

test('a warm-up ends exactly where the next real message begins, a minute later, with MemFrags connected', async () => {
  const hist = history(4);
  const { result, sent } = await warmUp([{ role: 'system', content: `${PROMPT}\n\n${time('41')}` }, ...hist], { hooks: memfragsHooks });
  assert.deepEqual(result, { warmed: true });
  const real = await realMessage([{ role: 'system', content: `${PROMPT}\n\n${time('42')}` }, ...hist, { role: 'user', content: 'And Robin again?' }], { hooks: memfragsHooks });
  assert.equal(real.messages.length, sent.messages.length + 1);
  assert.deepEqual(real.messages.slice(0, sent.messages.length), sent.messages, 'everything before the new message is identical');
  assert.match(JSON.stringify(sent.messages), /oldest friend/, 'the fragment rides along in the warm-up too');
  assert.match(real.messages.at(-1).content, /device currently reports[\s\S]*And Robin again\?$/, 'the time goes with the new message');
  assert.doesNotMatch(JSON.stringify(sent.messages), /device currently reports/, 'the warm-up leaves the time out');
  assert.equal(sent.max_tokens, 1);
  assert.equal(sent.stream, true);
  assert.equal('escapePodWarmup' in sent, false, 'the Pod’s own marker isn’t sent to the model');
});

test('a warm-up for a brand-new chat is the prompt alone, and a first message starts with it', async () => {
  const { sent } = await warmUp([{ role: 'system', content: `${PROMPT}\n\n${time('41')}` }]);
  const real = await realMessage([{ role: 'system', content: `${PROMPT}\n\n${time('42')}` }, { role: 'user', content: 'Hello' }]);
  assert.deepEqual(sent.messages, [{ role: 'system', content: PROMPT }]);
  assert.deepEqual(real.messages[0], sent.messages[0]);
});

test('only the local model warms up: any other engine, or the local model not set up, does nothing', async () => {
  const azure = await warmUp([{ role: 'system', content: PROMPT }], { env: { ...ENV, ESCAPE_POD_ENGINE: 'azure' } });
  assert.deepEqual(azure.result, { warmed: false, reason: 'not_local' });
  assert.equal(azure.sent, null);
  const off = await warmUp([{ role: 'system', content: PROMPT }], { env: { ...AZURE, ESCAPE_POD_ENGINE: 'local' } });
  assert.equal(off.result.warmed, false);
  assert.equal(off.sent, null);
});

test('the Lab’s own engine decides on a Password + KV portal; signed out is refused', async () => {
  const env = { ...ENV, ESCAPE_POD_ENGINE: 'azure', AUTH_SESSION_SECRET: SECRET };
  const lab = await warmUp([{ role: 'system', content: PROMPT }], { env, body: { engine: 'local' } });
  assert.deepEqual(lab.result, { warmed: true });
  const out = await warmUp([{ role: 'system', content: PROMPT }], { env, body: { engine: 'local' }, signedIn: false });
  assert.equal(out.response.status, 401);
});

test('the Lab’s MemFrags switch off: the warm-up leaves fragments out too, like the message will', async () => {
  const hist = history(3);
  const { sent } = await warmUp([{ role: 'system', content: PROMPT }, ...hist], { hooks: memfragsHooks, body: { memfrags: false } });
  assert.doesNotMatch(JSON.stringify(sent.messages), /oldest friend|Memory fragment/);
});

test('stopping a warm-up hangs up on the model while it is still reading', async () => {
  let modelSignal = null;
  const fetcher = (url, init) =>
    new Promise((resolve, reject) => {
      modelSignal = init.signal;
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  const response = await handleWarmup(post('escape-pod-local-warmup', { messages: [{ role: 'system', content: PROMPT }] }), { env: ENV, fetcher });
  const reader = response.body.getReader();
  while (!modelSignal) await new Promise((r) => setTimeout(r, 5));
  await reader.cancel();
  assert.equal(modelSignal.aborted, true);
});

test('a wake-up ping answers at once and sends nothing to any engine', async () => {
  const rec = recorder();
  const response = await handleStream(post('escape-pod-stream', {}, { headers: { 'X-Escape-Pod-Wake': '1' } }), { env: ENV, fetcher: rec.fetcher });
  assert.equal(response.status, 204);
  assert.equal(rec.bodies.length, 0);
});

// ── The page ───────────────────────────────────────────────────────────────

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const engineStatus = (engine, canSwitch = true) => ({
  engine,
  source: 'saved',
  canSwitch,
  memfrags: false,
  engines: { openai: { configured: true, missing: [] }, azure: { configured: true, missing: [] }, finetune: { configured: false, missing: [] }, local: { configured: true, enabled: true, missing: [] } }
});

function page({ engine = 'local', storage = {}, warmupAnswer } = {}) {
  const calls = [];
  const map = new Map(Object.entries(storage));
  const fetch = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    if (url.startsWith('/.netlify/functions/escape-pod-engine')) return json(200, engineStatus(engine));
    if (url === '/.netlify/functions/escape-pod-local-warmup') return warmupAnswer ? warmupAnswer(init) : json(200, { warmed: true });
    if (url === '/.netlify/functions/escape-pod-stream') {
      if (init.headers && init.headers['X-Escape-Pod-Wake']) return new Response(null, { status: 204 });
      return new Response('data: {"text":"Hello"}\n\nevent: done\ndata: {"model":"gemma-4-26b-a4b-it"}\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream', 'X-Escape-Pod-Engine': engine } });
    }
    throw new Error(`unexpected ${url}`);
  };
  const threads = {
    main1: { id: 'main1', title: 'Main', messages: history(3), updated: 3 },
    main2: { id: 'main2', title: 'Other', messages: history(2), updated: 2 },
    lab1: { id: 'lab1', title: 'Lab chat', lab: true, messages: history(2), updated: 1 }
  };
  const context = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    AbortController,
    Date,
    fetch,
    localStorage: { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) },
    threads,
    currentThreadId: 'main1',
    getCompanionSystemPrompt: () => PROMPT,
    getLocalTimeContext: () => time('41')
  };
  vm.runInNewContext(SCRIPT, context);
  return { pod: context.EscapePod, context, calls, threads, warmups: () => calls.filter((c) => c.url.endsWith('escape-pod-local-warmup')) };
}
const tick = () => new Promise((r) => setTimeout(r, 10));
// What any request carries of a saved message: who said it and what was said
// (its timestamp and Lab notes stay in the saved chat).
const whoAndWhat = (list) => plain(list).map(({ role, content }) => ({ role, content }));
function bubblePage() {
  const make = () => ({ className: '', innerHTML: '', textContent: '', setAttribute() {}, remove() {} });
  return { document: { createElement: make }, container: { children: [], appendChild(n) { this.children.push(n); } } };
}

test('after a reply is saved, the chat warms up: the prompt with the time, then the chat so far', async () => {
  const p = page();
  await p.pod.refresh();
  await tick();
  const before = p.warmups().length;
  p.threads.main1.messages.push({ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello', ...p.pod.replyExtras() });
  await tick();
  const sent = p.warmups().slice(before);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.messages[0], { role: 'system', content: `${PROMPT}\n\n${time('41')}` });
  assert.deepEqual(plain(sent[0].body.messages.slice(1)), whoAndWhat(p.threads.main1.messages));
});

test('the warm-up is the window the next message will get, even when that message makes older ones drop', async () => {
  const p = page();
  await p.pod.refresh();
  p.threads.main1.messages = history(11); // at 5 / 7, the 12th message drops 7
  p.pod.afterRender();
  await tick();
  const warm = p.warmups().at(-1).body.messages.slice(1);
  const next = { role: 'user', content: 'The 12th' };
  const real = p.pod.liveMessages(p.threads.main1.messages.concat([next]), 10);
  assert.deepEqual(plain(warm), whoAndWhat(real.slice(0, -1)), 'the same window, already dropped');
  assert.ok(warm.length < 22, 'older messages already gone');
});

test('drawing the same chat again doesn’t warm it up twice; opening another chat does', async () => {
  const p = page();
  await p.pod.refresh();
  await tick();
  const first = p.warmups().length;
  p.pod.afterRender();
  p.pod.afterRender();
  await tick();
  assert.equal(p.warmups().length, first);
  p.context.currentThreadId = 'main2';
  p.pod.afterRender();
  await tick();
  assert.equal(p.warmups().length, first + 1);
});

test('no warm-ups with any other engine', async () => {
  const p = page({ engine: 'azure' });
  await p.pod.refresh();
  p.pod.afterRender();
  await tick();
  assert.equal(p.warmups().length, 0);
});

test('sending in the same chat lets the warm-up finish; switching chats stops it', async () => {
  const stopped = [];
  const p = page({
    warmupAnswer: (init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          stopped.push(true);
          reject(new Error('aborted'));
        });
      })
  });
  await p.pod.refresh();
  await tick();
  const { document, container } = bubblePage();
  await p.pod.getReply({ messages: [{ role: 'user', content: 'Hi' }], thread: p.threads.main1, document, container });
  assert.equal(stopped.length, 0, 'same chat: left to finish');
  p.context.currentThreadId = 'main2';
  p.pod.afterRender();
  await tick();
  assert.equal(stopped.length, 1, 'another chat: the old warm-up is stopped');
});

test('in the Lab, warm-ups always run with the Lab’s engine; they aren’t a setting', async () => {
  const p = page();
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  p.pod.afterRender();
  await tick();
  assert.equal(p.warmups().at(-1).body.engine, 'local');
  assert.equal('warmups' in p.pod._internals.labSettings(), false);
  p.pod.liveMessages(p.threads.lab1.messages, 10);
  assert.equal('warmups' in p.pod._internals.labSetupStamp('local', 'm'), false);
});

test('a message that makes older ones drop is marked ↻ on its speed line', async () => {
  const p = page();
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  p.threads.lab1.messages = history(11).concat([{ role: 'user', content: 'The 12th' }]);
  p.pod.liveMessages(p.threads.lab1.messages, 10);
  const { document, container } = bubblePage();
  await p.pod.getReply({ messages: [{ role: 'user', content: 'The 12th' }], thread: p.threads.lab1, document, container });
  const extras = plain(p.pod.replyExtras());
  assert.equal(extras.speedTest.dropped, true);
  assert.match(p.pod._internals.formatSpeedTest(extras.speedTest), /↻ older messages dropped/);
  p.threads.lab1.messages.push({ role: 'assistant', content: 'r' }, { role: 'user', content: 'The 13th' });
  p.pod.liveMessages(p.threads.lab1.messages, 10);
  await p.pod.getReply({ messages: [{ role: 'user', content: 'x' }], thread: p.threads.lab1, document, container });
  assert.equal(plain(p.pod.replyExtras()).speedTest.dropped, undefined, 'the next one isn’t');
});

test('typing wakes the Pod’s chat function at most once a minute, and not for replies Ellivien’s own route handles', async () => {
  const p = page();
  await p.pod.refresh();
  const wakes = () => p.calls.filter((c) => c.init.headers && c.init.headers['X-Escape-Pod-Wake']).length;
  assert.equal(p.pod._internals.wakeChatFunction(1_000_000), true);
  assert.equal(p.pod._internals.wakeChatFunction(1_030_000), false);
  assert.equal(p.pod._internals.wakeChatFunction(1_061_000), true);
  assert.equal(wakes(), 2);
  const o = page({ engine: 'openai' });
  await o.pod.refresh();
  o.pod.setReplyStyle('all-at-once');
  assert.equal(o.pod._internals.wakeChatFunction(5_000_000), false);
});
