// Browser-side tests: the index.html edits against Ellivien's real
// sendMessage(), and escape-pod.js against the Pod's real stream route with
// fake engines. No browser is needed; the page is faked just enough.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { applyEdits, readEdits } from '../scripts/apply-index-edits.mjs';

const require = createRequire(import.meta.url);
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');

const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');
const BASIC = readFileSync(new URL('./fixtures/ellivien/send-message-basic.js.txt', import.meta.url), 'utf8');
const PASSWORD_KV = readFileSync(new URL('./fixtures/ellivien/send-message-password-kv.js.txt', import.meta.url), 'utf8');
const THREADS_BASIC = readFileSync(new URL('./fixtures/ellivien/thread-functions-basic.js.txt', import.meta.url), 'utf8');
const THREADS_PASSWORD_KV = readFileSync(new URL('./fixtures/ellivien/thread-functions-password-kv.js.txt', import.meta.url), 'utf8');
// A Password + KV portal with Ellivien Voice Mode: sendPortalTurn() and
// sendMessage(). Voice Mode doesn't change the thread functions.
const VOICE_MODE = readFileSync(new URL('./fixtures/ellivien/send-portal-turn-voice-mode.js.txt', import.meta.url), 'utf8');
// Her sendMessage() after her Flex update of 25 December 2026 (test/flex.test.mjs
// runs these edited).
const FLEX_BASIC = readFileSync(new URL('./fixtures/ellivien/send-message-flex-basic.js.txt', import.meta.url), 'utf8');
const FLEX_PASSWORD_KV = readFileSync(new URL('./fixtures/ellivien/send-message-flex-password-kv.js.txt', import.meta.url), 'utf8');
// Her current portal with Voice Mode wired in (test/voice-mode-current.test.mjs
// runs these edited).
const VOICE_CURRENT_BASIC = readFileSync(new URL('./fixtures/ellivien/voice-mode-current-basic.js.txt', import.meta.url), 'utf8');
const VOICE_CURRENT_PASSWORD_KV = readFileSync(new URL('./fixtures/ellivien/voice-mode-current-password-kv.js.txt', import.meta.url), 'utf8');
const VERSIONS = [
  { name: 'basic', send: BASIC, threadFns: THREADS_BASIC },
  { name: 'Password + KV', send: PASSWORD_KV, threadFns: THREADS_PASSWORD_KV },
  { name: 'with Voice Mode', send: VOICE_MODE, threadFns: THREADS_PASSWORD_KV, voice: true }
];
// Her page, cut down to the functions the edits change.
const pageOf = (version) => `<html><body><script>\n${version.send}\n${version.threadFns}\n</script>\n</body>\n</html>\n`;

// ── A page, faked just enough ──────────────────────────────────────────────

function fakeDocument() {
  const make = (tag) => ({
    tag,
    className: '',
    innerHTML: '',
    textContent: '',
    updates: 0,
    attrs: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    remove() {
      this.removed = true;
    }
  });
  return { createElement: make };
}

function fakeContainer() {
  return {
    children: [],
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 1000,
    appendChild(node) {
      this.children.push(node);
      // Count how many times a reply's words were redrawn.
      let html = node.innerHTML;
      Object.defineProperty(node, 'innerHTML', {
        get: () => html,
        set: (value) => {
          html = value;
          node.updates += 1;
        }
      });
    }
  };
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}

// Loads escape-pod.js fresh, as the page would, with the given fetch.
function loadPod({ fetch, storage = fakeStorage(), signedInAs, globals = {} } = {}) {
  const context = {
    ...globals,
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    Date,
    localStorage: storage,
    fetch,
    ...(signedInAs ? { buildPortalAuthHeaders: (h) => ({ ...h, Authorization: `Bearer ${signedInAs}` }) } : {})
  };
  vm.runInNewContext(SCRIPT, context);
  return context.EscapePod;
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const engineStatus = (engine, extra = {}) => ({
  engine,
  source: 'saved',
  canSwitch: true,
  engines: { openai: { configured: true }, azure: { configured: true }, finetune: { configured: false }, local: { configured: false } },
  ...extra
});

// ── The index.html edits ───────────────────────────────────────────────────

test('all nine edits match Ellivien’s real code in every version (basic, Password + KV, with Voice Mode)', () => {
  for (const version of VERSIONS) {
    const original = version.send;
    const result = applyEdits(pageOf(version));
    assert.deepEqual(result.problems, [], version.name);
    assert.equal(result.changed, true);
    assert.equal(result.applied.length, 9);
    assert.match(result.html, /window\.EscapePod\.getReply\(/);
    assert.match(result.html, /window\.EscapePod\.errorText\(error\)/);
    assert.match(result.html, /<script src="escape-pod\.js"><\/script>\n<\/body>/);
    assert.doesNotMatch(result.html, /openai-proxy/, 'the page no longer calls the proxy itself');
    // Thread saving is untouched.
    for (const line of original.split('\n').filter((l) => /saveThreads\(\);|markThreadDirty\(thread\.id\);/.test(l))) {
      assert.ok(result.html.includes(line), `kept: ${line.trim()}`);
    }
    // The reply line keeps everything after its start (the timestamp, in
    // the Password + KV version).
    const pushLine = original.split('\n').find((l) => l.includes("thread.messages.push({ role: 'assistant'"));
    assert.ok(result.html.includes(pushLine.replace('{ role:', '{ ...(window.EscapePod ? window.EscapePod.replyExtras() : {}), role:')));
    assert.match(result.html, /window\.EscapePod\.systemPrompt\(getCompanionSystemPrompt\(\)\)/);
    assert.match(result.html, /window\.EscapePod\.liveMessages\(thread\.messages, contextWindowSize\)/);
    assert.match(result.html, /\.\.\.\(window\.EscapePod \? window\.EscapePod\.replyExtras\(\) : \{\}\), role: 'assistant'/);
    assert.match(result.html, /window\.EscapePod\.afterRender\(\)/);
    assert.match(result.html, /window\.EscapePod\.showsThread\(thread\)/);
    assert.match(result.html, /window\.EscapePod\.tagNewThread\(thread\)/);
    // Only Voice Mode's sendPortalTurn() has a cancel signal to pass on.
    if (version.voice) {
      assert.match(result.html, /render: renderMessageMarkup,\n {6}signal\n {4}\}\);/);
      assert.match(result.html, /window\.EscapePod \? window\.EscapePod\.errorText\(error\) : \(error\.message \|\| /);
      assert.match(result.html, /if \(error\.status === 401\) showPortalPasswordGate\(\);/, 'its password screen is kept');
    } else {
      assert.doesNotMatch(result.html, /\bsignal\b/);
    }
    assert.equal(applyEdits(result.html).changed, false, 'a second run changes nothing');
  }
});

test('a page that has changed is left alone, with the edit named', () => {
  const changed = BASIC.replace("'Content-Type': 'application/json' }", "'Content-Type': 'application/json', 'X-Other': '1' }");
  const result = applyEdits(pageOf({ send: changed, threadFns: THREADS_BASIC }));
  assert.equal(result.changed, false);
  assert.match(result.problems.join(' '), /Edit 1/);
});

test('the edits file and the script read the same blocks', () => {
  const edits = readEdits();
  assert.equal(edits.length, 9);
  assert.equal(edits[0].finds.length, 6);
  assert.ok(BASIC.includes(edits[0].finds[0]));
  assert.ok(PASSWORD_KV.includes(edits[0].finds[1]));
  // After her Flex update, one FIND fits both her pages.
  assert.ok(FLEX_BASIC.includes(edits[0].finds[2]) && FLEX_PASSWORD_KV.includes(edits[0].finds[2]));
  assert.ok(VOICE_CURRENT_BASIC.includes(edits[0].finds[3]) && !VOICE_CURRENT_PASSWORD_KV.includes(edits[0].finds[3]));
  assert.ok(VOICE_CURRENT_PASSWORD_KV.includes(edits[0].finds[4]) && !VOICE_CURRENT_BASIC.includes(edits[0].finds[4]));
  assert.ok(edits[0].finds[3].includes(edits[0].finds[2]) && edits[0].finds[4].includes(edits[0].finds[2]), 'each contains the plain current version');
  assert.ok(VOICE_MODE.includes(edits[0].finds[5]));
  // Each FIND has its own REPLACE: Voice Mode's passes the cancel signal on,
  // and the Flex one passes her Flex choice and her "Flex is busy" dialog.
  assert.equal(edits[0].replaces[0], edits[0].replaces[1]);
  assert.match(edits[0].replaces[2], /useFlex: useFlexForMessage,\n {6}chooseFlexRetry,\n/);
  assert.match(edits[0].replaces[3], /signal: activeTurnSignal \|\| undefined/);
  assert.match(edits[0].replaces[4], /signal: activeTurnSignal \|\| undefined/);
  assert.match(edits[0].replaces[5], /\bsignal\n/);
  assert.equal(edits[1].finds.length, 4);
  assert.ok(PASSWORD_KV.includes(edits[1].finds[0]) && BASIC.includes(edits[1].finds[0]));
  assert.ok(FLEX_BASIC.includes(edits[1].finds[1]) && FLEX_PASSWORD_KV.includes(edits[1].finds[1]));
  assert.match(edits[1].replaces[1], /window\.EscapePod\.errorText\(error, notice\) : notice/);
  assert.ok(VOICE_CURRENT_BASIC.includes(edits[1].finds[2]) && VOICE_CURRENT_PASSWORD_KV.includes(edits[1].finds[2]));
  assert.match(edits[1].replaces[2], /window\.EscapePod\.errorText\(error, notice\) : notice/);
  assert.ok(VOICE_MODE.includes(edits[1].finds[3]));
  assert.ok(!VOICE_MODE.includes(edits[1].finds[0]), 'the older FIND can’t match the Voice Mode page too');
  // No page matches more than one version of an edit, except that a Voice
  // Mode page on the current portal has the plain current version inside its
  // own (the script uses the more specific one: test/voice-mode-current.test.mjs).
  for (const page of [BASIC, PASSWORD_KV, FLEX_BASIC, FLEX_PASSWORD_KV, VOICE_MODE]) {
    for (const edit of edits.slice(0, 2)) assert.ok(edit.finds.filter((find) => page.includes(find)).length <= 1);
  }
  // On her Flex pages, all nine apply, and a second run changes nothing.
  for (const send of [FLEX_BASIC, FLEX_PASSWORD_KV]) {
    const result = applyEdits(pageOf({ send, threadFns: THREADS_BASIC }));
    assert.deepEqual(result.problems, []);
    assert.equal(result.applied.length, 9);
    assert.doesNotMatch(result.html, /requestReply\(/, 'her proxy call is replaced by the Pod’s');
    assert.equal(applyEdits(result.html).changed, false);
  }
  assert.ok(edits.slice(2).every((edit) => edit.finds.length === 1 && edit.replaces.length === 1));
});

test('a REPLACE is paired with its FIND by label, or shared', () => {
  const file = (body) => `EDIT 1 of 1: x\n\n${body}\n\nChecks after editing\n`;
  const block = (kind, label, text) => `--- ${kind}${label ? ` (${label})` : ''} ---\n${text}\n--- end ${kind === 'replace with' ? 'replace' : kind} ---\n`;
  const [edit] = readEdits(file(block('find', 'a', 'A') + block('find', 'b', 'B') + block('replace with', 'both', 'X') + block('replace with', 'b', 'Y')));
  assert.deepEqual(edit.replaces, ['X', 'Y']);
  assert.deepEqual(readEdits(file(block('find', '', 'A') + block('replace with', '', 'X')))[0].replaces, ['X']);
  assert.throws(() => readEdits(file(block('find', 'a', 'A') + block('replace with', 'one', 'X') + block('replace with', 'two', 'Y'))), /no REPLACE/);
  assert.throws(() => readEdits(file(block('find', 'a', 'A') + block('replace with', 'a', 'X') + block('replace with', 'spare', 'Y'))), /no FIND uses/);
});

// Loads the edited sendMessage() (and, with Voice Mode, sendPortalTurn()),
// with the page's other functions faked.
function loadEditedPage(original, getReply, extras = {}) {
  const version = VERSIONS.find((v) => v.send === original);
  const edited = applyEdits(pageOf(version)).html;
  const from = edited.includes('async function sendPortalTurn(') ? edited.indexOf('async function sendPortalTurn(') : edited.indexOf('async function sendMessage()');
  const source = edited.slice(from, edited.indexOf('\n}\n', edited.indexOf('async function sendMessage()')) + 2);
  const thread = { messages: [] };
  const shown = [];
  const page = {
    passwordGate: 0,
    showPortalPasswordGate() {
      page.passwordGate += 1;
    },
    input: { value: 'Hi there', disabled: false, style: {}, focus() {} },
    sendBtn: { disabled: false },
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
      errorText: () => 'A plain message.',
      systemPrompt: (main) => main,
      liveMessages: (messages, size) => (size === 0 ? messages : messages.slice(-size)),
      replyExtras: () => extras
    }
  };
  const context = vm.createContext(page);
  vm.runInContext(`${source}\nthis.sendMessage = sendMessage;${version.voice ? '\nthis.sendPortalTurn = sendPortalTurn;' : ''}`, context);
  return { context, thread, shown, page };
}

// Runs the edited sendMessage() itself, as when Send is tapped.
async function runEditedSendMessage(original, getReply, extras = {}) {
  const { context, thread, shown } = loadEditedPage(original, getReply, extras);
  await context.sendMessage();
  return { thread, shown };
}

test('the edited sendMessage() saves the Pod’s reply to the thread, in every version', async () => {
  for (const original of [BASIC, PASSWORD_KV, VOICE_MODE]) {
    let asked = null;
    const { thread, shown } = await runEditedSendMessage(
      original,
      async (options) => {
        asked = options;
        return 'Hello from the Pod';
      },
      { speedTest: { firstWordMs: 800, totalMs: 2400, engine: 'azure' } }
    );
    assert.equal(asked.thread, thread, 'the Pod is told which chat the reply is for');
    assert.deepEqual({ ...thread.messages.at(-1).speedTest }, { firstWordMs: 800, totalMs: 2400, engine: 'azure' }, 'speed numbers saved with the reply');
    assert.deepEqual(asked.messages.at(-1), thread.messages[0]);
    assert.equal(asked.messages[0].role, 'system');
    assert.equal(asked.reasoningEffort, 'medium');
    assert.equal(asked.verbosity, 'high');
    assert.equal(thread.messages.at(-1).role, 'assistant');
    assert.equal(thread.messages.at(-1).content, 'Hello from the Pod');
    assert.deepEqual(shown, [{ role: 'user', text: 'Hi there' }], 'the Pod shows the reply itself, so the page doesn’t show it twice');
  }
});

test('the edited sendMessage() shows the Pod’s plain error and saves nothing', async () => {
  for (const original of [PASSWORD_KV, VOICE_MODE]) {
    const { thread, shown } = await runEditedSendMessage(original, async () => {
      throw new Error('boom');
    });
    assert.equal(thread.messages.length, 1);
    assert.deepEqual(shown.at(-1), { role: 'assistant', text: 'A plain message.' });
  }
});

test('with Voice Mode, a spoken turn passes its cancel signal to the Pod and gets the reply back', async () => {
  let asked = null;
  const { context, thread } = loadEditedPage(VOICE_MODE, async (options) => {
    asked = options;
    return 'Spoken reply';
  });
  const controller = new AbortController();
  // Voice Mode calls sendPortalTurn() through EllivienPortalVoiceHost.sendTurn.
  assert.equal(await context.sendPortalTurn('Said out loud', { signal: controller.signal }), 'Spoken reply');
  assert.equal(asked.signal, controller.signal);
  assert.deepEqual(thread.messages.map((m) => [m.role, m.content]), [['user', 'Said out loud'], ['assistant', 'Spoken reply']]);
});

test('with Voice Mode, a signed-out Pod reply opens the portal’s password screen', async () => {
  const { PodError } = loadPod()._internals;
  const { context, page, thread } = loadEditedPage(VOICE_MODE, async () => {
    throw new PodError({ errorCode: 'signed_out', status: 401, engine: 'azure' });
  });
  const error = await context.sendPortalTurn('Hello?').then(() => null, (e) => e);
  assert.equal(error.status, 401);
  assert.equal(page.passwordGate, 1);
  assert.equal(thread.messages.length, 1, 'no reply saved');
});

// ── Reading the stream ─────────────────────────────────────────────────────

test('events are read however the network splits them', () => {
  const { createEventReader } = loadPod()._internals;
  const reader = createEventReader();
  const all = [];
  const wire = ': still reading\n\nevent: meta\ndata: {"engine":"azure"}\n\ndata: {"text":"Hel"}\r\n\r\ndata: {"text":"lo 👋"}\n\nevent: done\ndata: {"finishReason":"stop"}\n\n';
  for (const piece of wire.match(/[\s\S]{1,3}/g)) all.push(...reader.push(piece));
  all.push(...reader.end());
  assert.deepEqual(
    JSON.parse(JSON.stringify(all.map((e) => [e.event, e.data]))),
    [
      ['meta', { engine: 'azure' }],
      ['message', { text: 'Hel' }],
      ['message', { text: 'lo 👋' }],
      ['done', { finishReason: 'stop' }]
    ]
  );
});

test('only OpenAI with All at once uses Ellivien’s proxy', () => {
  const { chooseRoute } = loadPod()._internals;
  assert.equal(chooseRoute('openai', 'all-at-once'), 'openai');
  assert.equal(chooseRoute('openai', 'as-written'), 'stream');
  for (const engine of ['azure', 'finetune', 'local', '']) {
    assert.equal(chooseRoute(engine, 'all-at-once'), 'stream');
  }
});

// ── Getting a reply through the real stream route ──────────────────────────

const AZURE_ENV = {
  ESCAPE_POD_ENGINE: 'azure',
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
const words = (...parts) =>
  parts.map((p) => `data: ${JSON.stringify({ model: 'gpt-4o', choices: [{ delta: { content: p } }] })}\n\n`).join('') +
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
const sse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

// The page's fetch: Pod routes go to the real handler, with a fake engine.
function portal({ engine = 'azure', azure = async () => sse(words('Hello', ', ', 'friend.')), env = AZURE_ENV, openaiProxy, engineReply } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.startsWith('/.netlify/functions/escape-pod-engine')) return engineReply ? engineReply() : json(200, engineStatus(engine));
    if (url === '/.netlify/functions/openai-proxy') return openaiProxy(init);
    if (url === '/.netlify/functions/escape-pod-stream') {
      const request = new Request(`https://portal.example${url}`, { ...init, headers: { ...init.headers, host: 'portal.example' } });
      return handleStream(request, { env, fetcher: azure, storeFetcher: async () => json(200, { value: null }), pingMs: 20, deadlineMs: 2000 });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}

function replyOptions(extra = {}) {
  const typing = { removed: false, remove() { this.removed = true; } };
  const container = fakeContainer();
  return { options: { messages: [{ role: 'user', content: 'Hi' }], reasoningEffort: 'medium', verbosity: 'high', typing, container, document: fakeDocument(), render: (t) => `<p>${t}</p>`, ...extra }, typing, container };
}

test('As it’s written: the reply is drawn as each word arrives', async () => {
  const { fetch } = portal();
  const pod = loadPod({ fetch });
  pod.setReplyStyle('as-written');
  const { options, typing, container } = replyOptions({ fetch });
  const text = await pod.getReply(options);
  assert.equal(text, 'Hello, friend.');
  assert.equal(typing.removed, true);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].className, 'message assistant');
  assert.equal(container.children[0].innerHTML, '<p>Hello, friend.</p>');
  assert.ok(container.children[0].updates >= 3, 'redrawn per word');
});

test('All at once: Azure still streams on the wire, and the reply is drawn once when finished', async () => {
  const { fetch, calls } = portal();
  const pod = loadPod({ fetch });
  const { options, container } = replyOptions({ fetch });
  assert.equal(pod.replyStyle(), 'all-at-once', 'the default');
  assert.equal(await pod.getReply(options), 'Hello, friend.');
  assert.equal(container.children[0].updates, 1);
  assert.ok(calls.some((c) => c.url === '/.netlify/functions/escape-pod-stream'));
});

test('OpenAI with All at once goes to Ellivien’s proxy with her exact request and sign-in', async () => {
  let sent = null;
  const { fetch, calls } = portal({
    engine: 'openai',
    openaiProxy: async (init) => {
      sent = init;
      return json(200, { message: 'From her proxy' });
    }
  });
  const pod = loadPod({ fetch, signedInAs: 'session-token' });
  const { options, container } = replyOptions({ fetch });
  assert.equal(await pod.getReply(options), 'From her proxy');
  assert.deepEqual(JSON.parse(sent.body), { messages: [{ role: 'user', content: 'Hi' }], reasoningEffort: 'medium', verbosity: 'high' });
  assert.equal(sent.headers.Authorization, 'Bearer session-token');
  assert.equal(container.children[0].innerHTML, '<p>From her proxy</p>');
  assert.equal(calls.filter((c) => c.url.includes('escape-pod-stream')).length, 0);
});

test('if the engine choice can’t be read, the stream route decides (never a guess)', async () => {
  const { fetch, calls } = portal({ engineReply: () => json(500, { error: 'store down' }) });
  const pod = loadPod({ fetch, storage: fakeStorage({ escapePodEngine: 'openai' }) });
  const { options } = replyOptions({ fetch });
  assert.equal(await pod.getReply(options), 'Hello, friend.');
  assert.equal(calls.filter((c) => c.url === '/.netlify/functions/openai-proxy').length, 0);
});

test('a reply that stops partway keeps its words and says it was cut off', async () => {
  const { fetch } = portal({
    azure: async () => sse(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Half a ' } }] })}\n\n`)
  });
  const pod = loadPod({ fetch });
  const { options, container } = replyOptions({ fetch });
  assert.equal(await pod.getReply(options), 'Half a ');
  assert.equal(container.children.length, 2);
  assert.equal(container.children[1].className, 'escape-pod-note');
  assert.match(container.children[1].textContent, /cut off/);
});

test('a failure before any words is thrown with the server’s plain message', async () => {
  const { fetch } = portal({ azure: async () => json(429, { error: { code: '429', message: 'Rate limit' } }) });
  const pod = loadPod({ fetch });
  const { options, container } = replyOptions({ fetch });
  const error = await pod.getReply(options).then(() => null, (e) => e);
  assert.ok(error, 'it threw');
  assert.equal(error.info.engine, 'azure');
  assert.equal(pod.errorText(error), 'Azure is busy right now. Wait a moment and try again.');
  assert.equal(container.children.length, 0, 'nothing half-drawn left behind');
});

// ── Ellivien Voice Mode ────────────────────────────────────────────────────

test('the cancel signal reaches both routes', async () => {
  for (const engine of ['openai', 'azure']) {
    const controller = new AbortController();
    const { fetch, calls } = portal({ engine, openaiProxy: async () => json(200, { message: 'From her proxy' }) });
    const pod = loadPod({ fetch });
    await pod.getReply(replyOptions({ fetch, signal: controller.signal }).options);
    const reply = calls.find((c) => c.url === '/.netlify/functions/openai-proxy' || c.url === '/.netlify/functions/escape-pod-stream');
    assert.equal(reply.init.signal, controller.signal, engine);
  }
  // Without one (a portal without Voice Mode), the request is as before.
  const { fetch, calls } = portal();
  await loadPod({ fetch }).getReply(replyOptions({ fetch }).options);
  assert.equal('signal' in calls.find((c) => c.url.includes('escape-pod-stream')).init, false);
});

test('a cancelled reply stops reading, takes away its words, and passes the cancel on', async () => {
  const controller = new AbortController();
  const body = new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('data: {"text":"Half a "}\n\n'));
      // …and then nothing more, until it's cancelled.
    }
  });
  const fetch = async (url) =>
    url.startsWith('/.netlify/functions/escape-pod-engine')
      ? json(200, engineStatus('azure'))
      : new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const pod = loadPod({ fetch });
  pod.setReplyStyle('as-written');
  const { options, container } = replyOptions({ fetch, signal: controller.signal });
  const pending = pod.getReply(options);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.children[0].innerHTML, '<p>Half a </p>', 'words were being drawn');
  controller.abort();
  const error = await pending.then(() => null, (e) => e);
  assert.equal(error.name, 'AbortError');
  assert.equal(container.children[0].removed, true, 'the half-drawn reply is taken away');
  assert.equal(container.children.length, 1, 'no “cut off” note');
});

test('a reply cancelled before it starts sends nothing', async () => {
  const controller = new AbortController();
  controller.abort();
  const { fetch, calls } = portal();
  const error = await loadPod({ fetch })
    .getReply(replyOptions({ fetch, signal: controller.signal }).options)
    .then(() => null, (e) => e);
  assert.equal(error.name, 'AbortError');
  assert.equal(calls.filter((c) => c.url.includes('escape-pod-stream')).length, 0);
});

test('Voice Mode’s read-aloud button is added once, to the finished reply', async () => {
  for (const style of ['as-written', 'all-at-once']) {
    for (const engine of ['azure', 'openai']) {
      const added = [];
      const { fetch } = portal({ engine, openaiProxy: async () => json(200, { message: 'Hello, friend.' }) });
      const pod = loadPod({ fetch, globals: { addVoiceModeReadAloud: (row, text) => added.push({ row, text }) } });
      pod.setReplyStyle(style);
      const { options, container } = replyOptions({ fetch });
      await pod.getReply(options);
      assert.equal(added.length, 1, `${engine}, ${style}`);
      assert.equal(added[0].row, container.children[0]);
      assert.equal(added[0].text, 'Hello, friend.');
    }
  }
});

test('a Pod error carries the status and plain message the portal and Voice Mode read', () => {
  const { PodError } = loadPod()._internals;
  const signedOut = new PodError({ errorCode: 'signed_out' });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.message, loadPod().errorText(signedOut));
  const busy = new PodError({ errorCode: 'azure_error', status: 429, engine: 'azure', error: 'Rate limit' });
  assert.equal(busy.status, 429);
  assert.equal(busy.message, 'Azure is busy right now. Wait a moment and try again.');
  assert.equal('status' in new PodError({ errorCode: 'cut_off' }), false, 'no status when there wasn’t one');
});

test('an asleep fine-tune gets the “tap Wake” message', async () => {
  const { fetch } = portal({
    engine: 'finetune',
    env: { ESCAPE_POD_ENGINE: 'finetune', AZURE_FINETUNE_ENDPOINT: 'https://ft.example', AZURE_FINETUNE_API_KEY: 'k', AZURE_FINETUNE_DEPLOYMENT: 'd' }
  });
  // A stream route that says the fine-tune is asleep, as the real gate does.
  const pod = loadPod({
    fetch: async (url, init) =>
      url.includes('escape-pod-stream')
        ? json(409, { error: 'The fine-tune is asleep. Tap Wake above the message box, then send again.', errorCode: 'finetune_asleep', engine: 'finetune' })
        : fetch(url, init)
  });
  const error = await pod.getReply(replyOptions().options).then(() => null, (e) => e);
  assert.equal(pod.errorText(error), 'The fine-tune is asleep. Tap Wake above the message box, then send again.');
});

test('plain messages for the common failures', () => {
  const pod = loadPod();
  const { PodError } = pod._internals;
  const say = (info) => pod.errorText(new PodError(info));
  assert.match(say({ status: 401, error: 'Unauthorized' }), /signed out/);
  assert.match(say({ errorCode: 'local_unreachable', error: "The local model isn't answering right now." }), /isn't answering/);
  assert.match(say({ errorCode: 'reply_timeout', error: "The reply took longer than Netlify's 60-second limit" }), /60-second/);
  assert.equal(say({ errorCode: 'azure_error', engine: 'azure', error: 'Content filtered.' }), "Azure couldn't answer: Content filtered.");
  assert.match(say({ errorCode: 'local_not_configured', error: 'The local model is chosen, but it isn’t set up yet (missing LOCAL_MODEL_URL).' }), /LOCAL_MODEL_URL/);
  assert.match(say({ errorCode: 'cut_off' }), /cut off/);
  const offline = new TypeError('Failed to fetch');
  assert.match(pod.errorText(offline), /couldn't reach its server/);
  assert.match(pod.errorText(new Error('x')), /Sorry, something went wrong/);
});

// ── The controls, as data ──────────────────────────────────────────────────

test('the fine-tune pill: asleep, no minutes, waking, awake, nearly out, not set up', () => {
  const { pillView } = loadPod()._internals;
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(pillView({ configured: true, state: 'asleep', canWake: true, minutesAvailable: 30 }).button), { action: 'wake', label: 'Wake (30 min)' });
  assert.equal(pillView({ configured: true, state: 'asleep', canWake: false, minutesAvailable: 2 }).button, null);
  assert.match(pillView({ configured: true, state: 'asleep', canWake: false }).text, /no minutes left today/);
  const waking = pillView({ configured: true, state: 'waking' });
  assert.match(waking.text, /Waking/);
  assert.equal(waking.button, null);
  const awake = pillView({ configured: true, state: 'awake', minutesLeft: 22, warn: false });
  assert.equal(awake.text, 'The fine-tune is awake · 22 min left');
  assert.deepEqual(plain(awake.button), { action: 'sleep', label: 'Sleep' });
  const low = pillView({ configured: true, state: 'awake', minutesLeft: 4, warn: true });
  assert.equal(low.warn, true);
  assert.match(low.text, /only 4 min left/);
  assert.equal(pillView({ configured: false, state: 'unavailable' }).hidden, true);
  assert.equal(pillView(null).hidden, true);
  assert.equal(pillView({ configured: true, state: 'asleep', canWake: true, minutesAvailable: 30 }, { busy: true }).button.label, 'Waking…');
});

test('the fine-tune pill with free hosting: no minutes, plain Wake, no Sleep, and a refreshing note', () => {
  const { pillView } = loadPod()._internals;
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const free = { configured: true, freeHosting: true };
  assert.deepEqual(plain(pillView({ ...free, state: 'asleep', canWake: true }).button), { action: 'wake', label: 'Wake' });
  assert.match(pillView({ ...free, state: 'waking' }).text, /Waking the fine-tune/);
  assert.match(pillView({ ...free, state: 'waking', refreshing: true }).text, /24-hour limit/);
  const awake = pillView({ ...free, state: 'awake' });
  assert.equal(awake.text, 'The fine-tune is awake · free hosting');
  assert.equal(awake.button, null, 'no Sleep button: free hosting just stays awake');
  assert.equal(awake.warn, undefined);
});

test('the reply-style button: saved per device, and lockable for speed-test mode', () => {
  const storage = fakeStorage();
  const pod = loadPod({ storage });
  pod.setReplyStyle('as-written');
  assert.equal(storage.map.get('escapePodReplyStyle'), 'as-written');
  assert.equal(loadPod({ storage }).replyStyle(), 'as-written', 'remembered on reload');
  pod.setReplyStyle('all-at-once');
  pod.lockReplyStyle('as-written', 'Speed test mode is on, so replies stream.');
  assert.equal(pod.replyStyle(), 'as-written');
  const view = pod._internals.styleView();
  assert.equal(view.buttons.find((b) => b.id === 'all-at-once').disabled, true);
  assert.equal(view.note, 'Speed test mode is on, so replies stream.');
  pod.unlockReplyStyle();
  assert.equal(pod.replyStyle(), 'all-at-once', 'back to the saved choice');
});

test('the engine buttons: unset engines grayed out; a basic portal can’t switch', async () => {
  const pod = loadPod({ fetch: async () => json(200, engineStatus('azure')) });
  await pod.refresh();
  const view = pod._internals.engineView();
  const byId = Object.fromEntries(view.buttons.map((b) => [b.id, b]));
  assert.equal(byId.azure.selected, true);
  assert.equal(byId.openai.disabled, false);
  assert.equal(byId.finetune.disabled, true);
  assert.equal(view.note, 'Your choice is saved for every device.');

  const basic = loadPod({ fetch: async () => json(200, engineStatus('openai', { canSwitch: false, source: 'setting' })) });
  await basic.refresh();
  const basicView = basic._internals.engineView();
  assert.ok(basicView.buttons.every((b) => b.disabled));
  assert.match(basicView.note, /Password \+ KV/);
});

test('the fine-tune pill says when Azure couldn’t finish waking it', () => {
  const { pillView } = loadPod()._internals;
  const view = pillView({ configured: true, state: 'asleep', canWake: true, minutesAvailable: 26, wakeFailed: true });
  assert.match(view.problem, /Azure couldn’t finish waking the fine-tune/);
  assert.equal(view.button.action, 'wake');
  assert.equal(pillView({ configured: true, state: 'asleep', canWake: true, minutesAvailable: 26 }).problem, '');
});
