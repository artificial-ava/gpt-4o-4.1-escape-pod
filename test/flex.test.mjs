// Flex processing: Ellivien's "Use Flex processing" (OpenAI, from her update
// of 25 December 2026). Azure, the fine-tune and the local model ignore it
// (none of their GPT-4o or GPT-4.1 models offers Flex). Every engine here is
// fake: no keys, no network. Her rules, which the Pod keeps: Standard unless
// chosen; never sent at full price instead; Flex being busy (nothing charged)
// never retries by itself, and her dialog offers Retry Flex, Standard for
// this message only, or Cancel, up to three times.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { applyEdits } from '../scripts/apply-index-edits.mjs';

const require = createRequire(import.meta.url);
const engines = require('../netlify/functions/_escape-pod/engines.cjs');
const { createReplyStream, retryAfterMs } = require('../netlify/functions/_escape-pod/stream.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');

// Ellivien's real openai-model-config.js: after her Flex update, and before it.
const WITH_FLEX = require('./fixtures/ellivien/openai-model-config.js');
const BEFORE_FLEX = require('./fixtures/ellivien/openai-model-config-before-flex.js');
const portalOf = (config) => ({ buildResponseRequest: config.buildResponseRequest, getModelConfig: config.getModelConfig });

const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');
const fixture = (name) => readFileSync(new URL(`./fixtures/ellivien/${name}`, import.meta.url), 'utf8');

const MESSAGES = [
  { role: 'system', content: 'You are Robin, a test companion.' },
  { role: 'user', content: 'Hello' }
];
const OPENAI = { OPENAI_API_KEY: 'test-openai-key', OPENAI_MODEL: 'gpt-5.6-sol', ESCAPE_POD_ENGINE: 'openai' };
const AZURE = {
  ESCAPE_POD_ENGINE: 'azure',
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
const BACKUP = {
  AZURE_OPENAI_BACKUP_ENDPOINT: 'https://other-region.example',
  AZURE_OPENAI_BACKUP_API_KEY: 'test-backup-key',
  AZURE_OPENAI_BACKUP_DEPLOYMENT: 'companion-4o-backup'
};
const LOCAL = {
  LOCAL_MODEL_ENABLED: 'true',
  LOCAL_MODEL_URL: 'https://home-computer.example',
  LOCAL_MODEL_NAME: 'test-local-model',
  LOCAL_MODEL_API_KEY: 'test-local-key'
};
const FAST = { pingMs: 20, deadlineMs: 200, hangupWaitMs: 20, hangupSettleMs: 5 };

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const sse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
const azureWords = (...parts) =>
  parts.map((p) => `data: ${JSON.stringify({ model: 'gpt-5.6-sol', choices: [{ delta: { content: p } }] })}\n\n`).join('') +
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
const ev = (type, fields = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const openaiWords = (...words) =>
  [
    ev('response.created', { response: { model: 'gpt-5.6-sol', status: 'in_progress' } }),
    ...words.map((delta) => ev('response.output_text.delta', { delta })),
    ev('response.completed', { response: { model: 'gpt-5.6-sol', status: 'completed' } })
  ].join('');
const flexUnavailable = () => json(429, { error: { code: 'flex_unavailable', message: 'Flex is unavailable.' } }, { 'retry-after-ms': '1200', 'retry-after': '3' });

// A fake engine: answers in order (each a function making a fresh Response),
// and remembers every request. An answer of 'hang' never comes.
function engine(answers) {
  const calls = [];
  const queue = [...answers];
  const fetcher = async (url, init, timeoutMs) => {
    calls.push({ url, body: JSON.parse(init.body), timeoutMs });
    const next = queue.shift();
    if (next === 'hang') {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    if (!next) throw new Error('no answer left');
    return next();
  };
  return { fetcher, calls };
}

async function collect(readable) {
  const text = await new Response(readable).text();
  const events = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim() || block.startsWith(':')) continue;
    const eventLine = block.split('\n').find((line) => line.startsWith('event: '));
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    events.push({ event: eventLine ? eventLine.slice(7) : 'message', data: JSON.parse(dataLine.slice(6)) });
  }
  return { events, names: events.map((e) => e.event), words: events.filter((e) => e.event === 'message').map((e) => e.data.text).join('') };
}

function streamRequest(body) {
  return new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example' },
    body: JSON.stringify(body)
  });
}

// ── Building the request ───────────────────────────────────────────────────

test('OpenAI: Flex only when chosen, built by her own config; Standard is sent as Standard', () => {
  const target = engines.engineTarget('openai', OPENAI);
  const ask = (choice) => engines.requestBody(target, { messages: MESSAGES, reasoningEffort: 'high', ...choice }, OPENAI, portalOf(WITH_FLEX));
  assert.deepEqual(ask({ useFlex: true }), WITH_FLEX.buildResponseRequest({ messages: MESSAGES, reasoningEffort: 'high', useFlex: true }, OPENAI));
  assert.equal(ask({ useFlex: true }).service_tier, 'flex');
  assert.equal(ask({ useFlex: false }).service_tier, 'default');
  assert.equal(ask({}).service_tier, 'default');
});

test('OpenAI: a Flex choice is refused, never sent at full price, when her config can’t do Flex', () => {
  const target = engines.engineTarget('openai', OPENAI);
  // A model without Flex.
  assert.throws(
    () => engines.requestBody(target, { messages: MESSAGES, useFlex: true }, { ...OPENAI, OPENAI_MODEL: 'gpt-5.5' }, portalOf(WITH_FLEX)),
    { code: 'openai_flex_unsupported', statusCode: 400 }
  );
  // A portal from before her Flex update: its config would quietly drop it.
  assert.throws(() => engines.requestBody(target, { messages: MESSAGES, useFlex: true }, OPENAI, portalOf(BEFORE_FLEX)), { code: 'openai_flex_unsupported' });
  assert.throws(() => engines.requestBody(target, { messages: MESSAGES, useFlex: true }, OPENAI, { buildResponseRequest: WITH_FLEX.buildResponseRequest }), {
    code: 'openai_flex_unsupported'
  });
  // Without a Flex choice, an older config works exactly as before.
  assert.equal(engines.requestBody(target, { messages: MESSAGES }, OPENAI, portalOf(BEFORE_FLEX)).service_tier, undefined);
  for (const odd of ['true', 1, null, {}]) {
    assert.throws(() => engines.requestBody(target, { messages: MESSAGES, useFlex: odd }, OPENAI, portalOf(WITH_FLEX)), { code: 'invalid_flex', statusCode: 400 });
  }
});

test('Azure, the fine-tune and the local model ignore her Flex choice', () => {
  assert.equal(engines.requestBody(engines.engineTarget('local', LOCAL), { messages: MESSAGES, useFlex: true }, LOCAL).service_tier, undefined);
  assert.equal(engines.requestBody(engines.engineTarget('azure', AZURE), { messages: MESSAGES, useFlex: true }, AZURE).service_tier, undefined);
  assert.equal(engines.requestBody({ engine: 'finetune' }, { messages: MESSAGES, useFlex: true }, {}).service_tier, undefined);
});

test('a Flex request gets one try (no quiet retry) and a longer wait; Standard keeps its retry and backup', async () => {
  const target = engines.engineTarget('openai', OPENAI);
  const flex = engine([() => json(429, {}), () => json(429, {})]);
  const { response } = await engines.sendChat(target, { model: 'gpt-5.6-sol', input: [], service_tier: 'flex' }, { fetcher: flex.fetcher, wait: async () => {} });
  assert.equal(response.status, 429);
  assert.equal(flex.calls.length, 1);
  assert.ok(flex.calls[0].timeoutMs > 56000, 'waits past the stream’s own 56-second limit');
  const standard = engine([() => json(429, {}), () => json(429, {}), () => json(429, {})]);
  await engines.sendChat(engines.engineTarget('azure', { ...AZURE, ...BACKUP }), { messages: MESSAGES }, { fetcher: standard.fetcher, wait: async () => {} });
  assert.equal(standard.calls.length, 3);
  assert.ok(standard.calls[2].url.startsWith('https://other-region.example/'), 'the backup');
});

test('Azure answering a message sent with her Flex choice: sent as Standard, with the usual retry', async () => {
  const site = portal({ engineId: 'azure', env: AZURE, engineAnswers: [() => json(503, {}), () => sse(azureWords('Hi'))] });
  const { pod } = loadPod({ fetch: site.fetch });
  assert.equal(await pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: dialog([]).choose }).options), 'Hi');
  assert.deepEqual(site.engineCalls.map((c) => c.body.service_tier), [undefined, undefined]);
});

// ── Sending ────────────────────────────────────────────────────────────────

test('OpenAI Flex busy: one try, then a pod-error saying so, with OpenAI’s suggested wait', async () => {
  const { fetcher, calls } = engine([flexUnavailable]);
  const body = { ...engines.requestBody(engines.engineTarget('openai', OPENAI), { messages: MESSAGES, useFlex: true }, OPENAI, portalOf(WITH_FLEX)), stream: true };
  const out = await collect(createReplyStream({ target: engines.engineTarget('openai', OPENAI), body, fetcher, ...FAST }));
  assert.equal(calls.length, 1);
  assert.deepEqual(out.names, ['pod-error']);
  assert.deepEqual(out.events[0].data, {
    error: "OpenAI's Flex processing is busy right now. This attempt was free.",
    errorCode: 'flex_busy',
    status: 429,
    engine: 'openai',
    flexCapacity: true,
    retryMs: 1200,
    flex: true
  });
});

test('OpenAI: only its flex_unavailable code counts as Flex busy; another 429 is an ordinary error', async () => {
  const { fetcher, calls } = engine([() => json(429, { error: { code: 'rate_limit_exceeded', message: 'Slow down.' } })]);
  const body = { model: 'gpt-5.6-sol', input: [], service_tier: 'flex', stream: true };
  const out = await collect(createReplyStream({ target: engines.engineTarget('openai', OPENAI), body, fetcher, ...FAST }));
  assert.equal(calls.length, 1, 'still no quiet retry for a Flex request');
  assert.equal(out.events[0].data.flexCapacity, undefined);
  assert.equal(out.events[0].data.errorCode, 'openai_error');
  assert.equal(out.events[0].data.flex, true);
});

test('a Flex reply that runs out of time is marked Flex (it may still be charged); Standard’s isn’t', async () => {
  for (const flex of [true, false]) {
    const { fetcher } = engine(['hang']);
    const body = { model: 'gpt-5.6-sol', input: [], stream: true, ...(flex ? { service_tier: 'flex' } : {}) };
    const out = await collect(createReplyStream({ target: engines.engineTarget('openai', OPENAI), body, fetcher, ...FAST }));
    assert.equal(out.events[0].data.errorCode, 'reply_timeout');
    assert.equal(out.events[0].data.flex, flex ? true : undefined);
  }
});

test('the suggested wait is read as Ellivien’s proxy reads it', () => {
  const headers = (h) => new Headers(h);
  assert.equal(retryAfterMs(headers({ 'retry-after-ms': '1200', 'retry-after': '3' })), 1200);
  assert.equal(retryAfterMs(headers({ 'retry-after': '3' })), 3000);
  const inTwoSeconds = new Date(Date.now() + 2000).toUTCString();
  const fromDate = retryAfterMs(headers({ 'retry-after': inTwoSeconds }));
  assert.ok(fromDate > 0 && fromDate <= 2000);
  assert.equal(retryAfterMs(headers({ 'retry-after': 'soon' })), null);
  assert.equal(retryAfterMs(headers({})), null);
  assert.equal(retryAfterMs(undefined), null);
});

test('the stream route: Flex choices pass through to the engine; a bad one is refused before anything is sent', async () => {
  const flex = engine([() => sse(openaiWords('Hi'))]);
  const out = await collect((await handleStream(streamRequest({ messages: MESSAGES, useFlex: true }), { env: OPENAI, fetcher: flex.fetcher, ...portalOf(WITH_FLEX), ...FAST })).body);
  assert.equal(out.words, 'Hi');
  assert.equal(flex.calls[0].body.service_tier, 'flex');
  const bad = engine([]);
  const refused = await handleStream(streamRequest({ messages: MESSAGES, useFlex: 'yes' }), { env: OPENAI, fetcher: bad.fetcher, ...portalOf(WITH_FLEX) });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).errorCode, 'invalid_flex');
  assert.equal(bad.calls.length, 0);
});

// ── The browser ────────────────────────────────────────────────────────────

function fakeDocument() {
  return {
    createElement: (tag) => ({ tag, className: '', innerHTML: '', textContent: '', attrs: {}, setAttribute(n, v) { this.attrs[n] = v; }, remove() { this.removed = true; } })
  };
}
function fakeContainer() {
  return { children: [], scrollTop: 0, scrollHeight: 1000, clientHeight: 1000, appendChild(node) { this.children.push(node); } };
}
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}
function loadPod({ fetch, storage = fakeStorage(), globals = {} } = {}) {
  const context = { console, setTimeout, clearTimeout, TextDecoder, Date, Math, localStorage: storage, fetch, ...globals };
  vm.runInNewContext(SCRIPT, context);
  return { pod: context.EscapePod, context };
}
const statusOf = (engineId) => ({
  engine: engineId,
  source: 'saved',
  canSwitch: true,
  engines: { openai: { configured: true }, azure: { configured: true }, finetune: { configured: false }, local: { configured: false } }
});

// The page's fetch: Ellivien's proxy is faked; the Pod's stream route is the
// real one, with a fake engine behind it.
function portal({ engineId = 'openai', env = OPENAI, proxyAnswers = [], engineAnswers = [] } = {}) {
  const proxyCalls = [];
  const proxyQueue = [...proxyAnswers];
  const behind = engine(engineAnswers);
  const fetch = async (url, init = {}) => {
    if (url.startsWith('/.netlify/functions/escape-pod-engine')) return json(200, statusOf(engineId));
    if (url === '/.netlify/functions/openai-proxy') {
      proxyCalls.push(JSON.parse(init.body));
      const next = proxyQueue.shift();
      if (typeof next === 'function') return next();
      throw new Error('no proxy answer left');
    }
    if (url === '/.netlify/functions/escape-pod-stream') {
      const request = new Request(`https://portal.example${url}`, { ...init, headers: { ...init.headers, host: 'portal.example' } });
      return handleStream(request, { env, fetcher: behind.fetcher, ...portalOf(WITH_FLEX), storeFetcher: async () => json(200, { value: null }), wait: async () => {}, ...FAST, deadlineMs: 2000 });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, proxyCalls, engineCalls: behind.calls };
}

function replyOptions(extra = {}) {
  const typing = { removed: false, remove() { this.removed = true; } };
  const container = fakeContainer();
  return {
    options: { messages: [{ role: 'user', content: 'Hi' }], reasoningEffort: 'medium', verbosity: 'high', typing, container, document: fakeDocument(), render: (t) => `<p>${t}</p>`, ...extra },
    typing,
    container
  };
}

// Her "Flex is busy" dialog, answering as told, and remembering each wait.
function dialog(choices) {
  const asked = [];
  const queue = [...choices];
  return { asked, choose: async (delay) => { asked.push(delay); return queue.shift() || 'cancel'; } };
}

const busy = (retryMs = 900) => () => json(429, { flexCapacity: true, retryMs });
const ok = (message = 'ok') => () => json(200, { message });

test('her proxy (OpenAI, All at once): Retry Flex, then Standard for this message only, exactly as her page does', async () => {
  const site = portal({ proxyAnswers: [busy(), busy(), ok('Hello')] });
  const { pod } = loadPod({ fetch: site.fetch });
  const { choose, asked } = dialog(['retry', 'standard']);
  const { options, container } = replyOptions({ useFlex: true, chooseFlexRetry: choose });
  assert.equal(await pod.getReply(options), 'Hello');
  assert.deepEqual(site.proxyCalls.map((c) => c.useFlex), [true, true, false]);
  assert.deepEqual(asked, [900, 900]);
  assert.deepEqual(site.proxyCalls[0], { messages: [{ role: 'user', content: 'Hi' }], reasoningEffort: 'medium', verbosity: 'high', useFlex: true });
  assert.equal(container.children.length, 1);
});

test('the next message is Flex again: Standard was for one message only', async () => {
  const site = portal({ proxyAnswers: [busy(), ok('One'), ok('Two')] });
  const { pod } = loadPod({ fetch: site.fetch });
  const { choose } = dialog(['standard']);
  await pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options);
  await pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options);
  assert.deepEqual(site.proxyCalls.map((c) => c.useFlex), [true, false, true]);
});

test('Cancel says the attempt was free; three retries at most, then “still busy”', async () => {
  const cancelSite = portal({ proxyAnswers: [busy()] });
  const cancelled = loadPod({ fetch: cancelSite.fetch }).pod;
  await assert.rejects(cancelled.getReply(replyOptions({ useFlex: true, chooseFlexRetry: dialog(['cancel']).choose }).options), (error) => {
    assert.equal(cancelled.errorText(error), 'Cancelled. This Flex attempt was free.');
    return true;
  });
  const busySite = portal({ proxyAnswers: [busy(), busy(), busy(), busy(), busy()] });
  const stillBusy = loadPod({ fetch: busySite.fetch }).pod;
  const { choose, asked } = dialog(['retry', 'retry', 'retry', 'retry']);
  await assert.rejects(stillBusy.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options), (error) => {
    assert.equal(stillBusy.errorText(error), 'Flex is still busy. No charge for these attempts. Try later.');
    return true;
  });
  assert.equal(busySite.proxyCalls.length, 4, 'the first try and three retries');
  assert.equal(asked.length, 3);
});

test('no suggested wait: the dialog waits longer each time, as on her page', async () => {
  const site = portal({ proxyAnswers: [busy(null), busy(null), ok()] });
  const { pod } = loadPod({ fetch: site.fetch });
  const { choose, asked } = dialog(['retry', 'retry']);
  await pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options);
  assert.ok(asked[0] >= 1000 && asked[0] < 1500, String(asked[0]));
  assert.ok(asked[1] >= 2000 && asked[1] < 2500, String(asked[1]));
});

test('only Flex being busy opens the dialog: other failures never retry', async () => {
  for (const [answer, words] of [
    [() => json(429, { error: 'Rate limited' }), 'OpenAI is busy right now. Wait a moment and try again.'],
    [() => json(504, {}), 'The Flex reply took too long, so it was stopped. You may still be charged for it. Check your usage before resending.'],
    [() => json(400, { error: 'Invalid Flex selection' }), 'This portal\'s OpenAI model can\'t use Flex, so nothing was sent. Turn off “Use Flex processing” to use Standard.']
  ]) {
    const site = portal({ proxyAnswers: [answer] });
    const { pod } = loadPod({ fetch: site.fetch });
    const { choose, asked } = dialog(['retry']);
    await assert.rejects(pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options), (error) => {
      assert.equal(pod.errorText(error), words);
      return true;
    });
    assert.equal(asked.length, 0);
    assert.equal(site.proxyCalls.length, 1);
  }
});

test('Flex unticked on her page: her request says useFlex: false, as hers does; an older page sends none', async () => {
  const site = portal({ proxyAnswers: [ok(), ok()] });
  const { pod } = loadPod({ fetch: site.fetch });
  await pod.getReply(replyOptions({ useFlex: false }).options);
  await pod.getReply(replyOptions().options);
  assert.equal(site.proxyCalls[0].useFlex, false);
  assert.equal('useFlex' in site.proxyCalls[1], false);
});

test('As it’s written (OpenAI through the Pod): Flex busy opens the same dialog; Standard once is sent as Standard', async () => {
  const site = portal({ engineAnswers: [flexUnavailable, () => sse(openaiWords('Hello'))] });
  const { pod } = loadPod({ fetch: site.fetch });
  pod.setReplyStyle('as-written');
  const { choose, asked } = dialog(['standard']);
  assert.equal(await pod.getReply(replyOptions({ useFlex: true, chooseFlexRetry: choose }).options), 'Hello');
  assert.deepEqual(site.engineCalls.map((c) => c.body.service_tier), ['flex', 'default']);
  assert.deepEqual(asked, [1200]);
});

test('a reply that arrives after you’ve opened another chat is returned (and saved) but not drawn there', async () => {
  for (const style of ['all-at-once', 'as-written']) {
    const threads = { a: { id: 'a', messages: [] }, b: { id: 'b', messages: [] } };
    let context;
    const site = portal({
      proxyAnswers: [() => { context.currentThreadId = 'b'; return json(200, { message: 'Late reply' }); }],
      engineAnswers: [() => { context.currentThreadId = 'b'; return sse(openaiWords('Late ', 'reply')); }]
    });
    ({ context } = loadPod({ fetch: site.fetch, globals: { threads, currentThreadId: 'a' } }));
    context.EscapePod.setReplyStyle(style);
    const { options, container, typing } = replyOptions({ thread: threads.a });
    assert.equal(await context.EscapePod.getReply(options), 'Late reply', style);
    assert.equal(container.children.length, 0, `${style}: nothing drawn in the other chat`);
    assert.equal(typing.removed, true);
  }
});

test('failures the Pod can’t explain use the page’s own words; Flex failures say to check usage', () => {
  const { pod } = loadPod({ fetch: async () => json(200, {}) });
  const { PodError } = pod._internals;
  const hers = 'Reply unconfirmed. You may still be charged. Check usage before resending.';
  assert.equal(pod.errorText(new Error('boom'), hers), hers);
  assert.equal(pod.errorText(new TypeError('Failed to fetch'), hers), hers);
  assert.equal(pod.errorText(new TypeError('Failed to fetch')), "The portal couldn't reach its server. Check your connection and try again.", 'without her words, the Pod’s own');
  assert.match(pod.errorText(new PodError({ errorCode: 'reply_timeout', status: 504, flex: true })), /may still be charged/);
  assert.match(pod.errorText(new PodError({ errorCode: 'cut_off', engine: 'openai', flex: true })), /may still be charged/);
  assert.match(pod.errorText(new PodError({ errorCode: 'openai_unreachable', engine: 'openai', flex: true })), /^OpenAI couldn't be reached during a Flex reply/);
  assert.match(pod.errorText(new PodError({ errorCode: 'reply_timeout', status: 504 })), /Please try again/, 'Standard keeps its wording');
});

// ── Her page, edited ───────────────────────────────────────────────────────

const FLEX_PAGES = [
  { name: 'basic', send: fixture('send-message-flex-basic.js.txt'), threadFns: fixture('thread-functions-basic.js.txt') },
  { name: 'Password + KV', send: fixture('send-message-flex-password-kv.js.txt'), threadFns: fixture('thread-functions-password-kv.js.txt') }
];

function editedSendMessage(version, getReply, { flexTicked = true, flexVerified = true, errorText } = {}) {
  const html = applyEdits(`<html><body><script>\n${version.send}\n${version.threadFns}\n</script>\n</body>\n</html>\n`).html;
  const from = html.indexOf('async function sendMessage()');
  const source = html.slice(from, html.indexOf('\n}\n', from) + 2);
  const thread = { id: 't1', messages: [] };
  const shown = [];
  const chooseFlexRetry = async () => 'cancel';
  const page = {
    input: { value: 'Hi there', disabled: false, style: {}, focus() {} },
    sendBtn: { disabled: false },
    flexToggle: { checked: flexTicked },
    flexVerified,
    chooseFlexRetry,
    currentThreadId: 't1',
    alert() {},
    messagesDiv: {},
    getCompanionSystemPrompt: () => 'You are a companion.',
    showCompanionPromptEditor() {},
    getCurrentThread: () => thread,
    displayMessage: (role, text) => shown.push({ role, text }),
    updateThreadTitle() {},
    saveThreads() {},
    markThreadDirty: async () => {},
    renderThreadList() {},
    showTyping: () => ({ remove() {} }),
    getContextWindowSize: () => 0,
    getLocalTimeContext: () => 'time',
    getReasoningEffort: () => 'medium',
    getTextVerbosity: () => 'high',
    renderMessageMarkup: (t) => t,
    console: { error() {} },
    Date
  };
  page.window = {
    EscapePod: {
      getReply,
      errorText: errorText || (() => 'A plain message.'),
      systemPrompt: (main) => main,
      liveMessages: (messages, size) => (size === 0 ? messages : messages.slice(-size)),
      replyExtras: () => ({})
    }
  };
  const context = vm.createContext(page);
  vm.runInContext(`${source}\nthis.sendMessage = sendMessage;`, context);
  return { send: () => context.sendMessage(), thread, shown, chooseFlexRetry };
}

test('her Flex page, edited: the Pod gets her Flex choice and her dialog, and the reply is saved', async () => {
  for (const version of FLEX_PAGES) {
    for (const ticked of [true, false]) {
      let asked = null;
      const page = editedSendMessage(version, async (options) => {
        asked = options;
        return 'Hello from the Pod';
      }, { flexTicked: ticked });
      await page.send();
      assert.equal(asked.useFlex, ticked, version.name);
      assert.equal(asked.chooseFlexRetry, page.chooseFlexRetry, 'her own dialog');
      assert.equal(asked.thread, page.thread);
      assert.equal(page.thread.messages.at(-1).content, 'Hello from the Pod');
      // Her basic page saves replies without a timestamp; Password + KV adds one.
      if (version.name === 'Password + KV') assert.ok(page.thread.messages.at(-1).timestamp, 'her timestamp is kept');
      assert.deepEqual(page.shown, [{ role: 'user', text: 'Hi there' }], 'the Pod draws the reply itself');
    }
  }
});

test('her Flex page, edited: a failure shows the Pod’s words, with hers passed along for anything the Pod can’t explain', async () => {
  for (const version of FLEX_PAGES) {
    let given = null;
    const page = editedSendMessage(version, async () => {
      throw new Error('boom');
    }, { errorText: (error, notice) => { given = notice; return `Pod: ${notice}`; } });
    await page.send();
    assert.equal(given, 'Reply unconfirmed. You may still be charged. Check usage before resending.');
    assert.deepEqual(page.shown.at(-1), { role: 'assistant', text: 'Pod: Reply unconfirmed. You may still be charged. Check usage before resending.' });
    assert.equal(page.thread.messages.length, 1, 'nothing saved for a failed reply');
  }
});

test('her guard stays: Flex ticked but not verified sends nothing, whichever engine answers', async () => {
  for (const version of FLEX_PAGES) {
    let called = false;
    const page = editedSendMessage(version, async () => {
      called = true;
      return 'should not happen';
    }, { flexVerified: false });
    await page.send();
    assert.equal(called, false, version.name);
    assert.equal(page.thread.messages.length, 0);
  }
});
