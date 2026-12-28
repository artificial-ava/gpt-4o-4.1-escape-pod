// The Lab and speed tests in the browser script, with the page faked just
// enough and the Pod's real stream route behind it with fake engines.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');
const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');

const SECRET = 'test-session-secret';
const ENV = {
  AUTH_SESSION_SECRET: SECRET,
  ESCAPE_POD_ENGINE: 'azure',
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o',
  LOCAL_MODEL_URL: 'https://local-model.example',
  LOCAL_MODEL_NAME: 'gemma-4-26b-a4b-it',
  LOCAL_MODEL_API_KEY: 'test-local-key',
  LOCAL_MODEL_ENABLED: 'true'
};
const plain = (value) => JSON.parse(JSON.stringify(value));
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sse = (text) => new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
const chunk = (data) => `data: ${JSON.stringify(data)}\n\n`;
const TIMINGS = { cache_n: 3415, prompt_n: 847, prompt_ms: 3712, predicted_n: 167, predicted_ms: 6204 };

function token() {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: Date.now() + 60000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}

const status = (engine, canSwitch = true, memfrags = false) => ({
  engine,
  source: 'saved',
  canSwitch,
  memfrags,
  engines: {
    openai: { configured: false, missing: ['OPENAI_API_KEY'] },
    azure: { configured: true, missing: [] },
    finetune: { configured: false, missing: ['AZURE_FINETUNE_ENDPOINT', 'AZURE_FINETUNE_API_KEY'] },
    local: { configured: true, enabled: true, missing: [] }
  }
});

// A portal: her chats as `threads`, the Pod's routes answered by the real
// stream handler with fake engines.
function portal({ canSwitch = true, engines = {}, storage = fakeStorage(), engineReply, memfrags = false } = {}) {
  const sent = [];
  const local = engines.local || (async () => sse(chunk({ model: 'gemma-4-26b-a4b-it', choices: [{ delta: { content: 'Hello ' } }] }) + chunk({ choices: [{ delta: { content: 'from the Lab.' } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: TIMINGS }) + 'data: [DONE]\n\n'));
  const azure = engines.azure || (async () => sse(chunk({ model: 'gpt-4o', choices: [{ delta: { content: 'Hello from Azure.' } }] }) + chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'));
  const env = canSwitch ? ENV : { ...ENV, AUTH_SESSION_SECRET: '' };
  const fetch = async (url, init = {}) => {
    if (url.startsWith('/.netlify/functions/escape-pod-engine')) return engineReply ? engineReply() : json(200, status('azure', canSwitch, memfrags));
    if (url === '/.netlify/functions/escape-pod-stream') {
      sent.push(JSON.parse(init.body));
      const request = new Request(`https://portal.example${url}`, { ...init, headers: { ...init.headers, host: 'portal.example', Authorization: `Bearer ${token()}` } });
      return handleStream(request, {
        env,
        fetcher: async (target, options) => (target.includes('local-model') ? local(target, options) : azure(target, options)),
        pingMs: 20,
        deadlineMs: 3000
      });
    }
    throw new Error(`unexpected ${url}`);
  };
  const threads = {
    main1: { id: 'main1', title: 'Main', messages: [], updated: 3 },
    lab1: { id: 'lab1', title: 'Lab chat', lab: true, messages: [], updated: 2 }
  };
  const context = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    Date,
    fetch,
    localStorage: storage,
    threads,
    currentThreadId: 'main1',
    rendered: 0,
    created: [],
    renderThreadList() {
      context.rendered += 1;
    },
    switchThread(id) {
      context.currentThreadId = id;
    },
    // As Ellivien's createNewThread does, with edit 9.
    createNewThread() {
      const thread = { id: `new${context.created.length + 1}`, title: 'New conversation', messages: [], updated: 9 };
      context.EscapePod.tagNewThread(thread);
      threads[thread.id] = thread;
      context.currentThreadId = thread.id;
      context.created.push(thread);
    }
  };
  vm.runInNewContext(SCRIPT, context);
  return { pod: context.EscapePod, context, sent, threads, storage };
}

function page() {
  const make = () => ({ className: '', innerHTML: '', textContent: '', setAttribute() {}, remove() {} });
  const container = { children: [], scrollTop: 0, scrollHeight: 1000, clientHeight: 1000, appendChild(n) { this.children.push(n); } };
  return { document: { createElement: make }, container };
}

function replyIn(p, threadId, extra = {}) {
  const { document, container } = page();
  p.context.currentThreadId = threadId;
  const thread = p.threads[threadId];
  return {
    container,
    run: () => p.pod.getReply({ messages: [{ role: 'user', content: 'Hi' }], thread, document, container, render: (t) => t, ...extra })
  };
}

// ── The Lab's room ─────────────────────────────────────────────────────────

test('the thread list shows the main chats or the Lab’s, never both', () => {
  const { pod, context, threads } = portal();
  assert.equal(pod.showsThread(threads.main1), true);
  assert.equal(pod.showsThread(threads.lab1), false);
  context.currentThreadId = 'lab1';
  assert.equal(pod.showsThread(threads.main1), false);
  assert.equal(pod.showsThread(threads.lab1), true);
});

test('going to the Lab opens its newest chat; coming back opens the newest main chat', () => {
  const { pod, context } = portal();
  pod.toggleLab();
  assert.equal(context.currentThreadId, 'lab1');
  assert.equal(pod.inLab(), true);
  pod.toggleLab();
  assert.equal(context.currentThreadId, 'main1');
  assert.ok(context.rendered >= 2, 'the list is redrawn each time');
});

test('with no chat on the other side, one is started there, tagged for that side', () => {
  const { pod, context, threads } = portal();
  delete threads.lab1;
  pod.toggleLab();
  assert.equal(context.created.length, 1);
  assert.equal(context.created[0].lab, true, 'started in the Lab');
  delete threads.main1;
  pod.toggleLab();
  assert.equal(context.created.length, 2);
  assert.equal(context.created[1].lab, undefined, 'a main chat, even though it was made from the Lab');
});

test('a New thread made inside the Lab stays in the Lab; one made outside stays out', () => {
  const { pod, context } = portal();
  context.createNewThread();
  assert.equal(context.created[0].lab, undefined);
  context.currentThreadId = 'lab1';
  context.createNewThread();
  assert.equal(context.created[1].lab, true);
  assert.equal(pod.inLab(), true);
});

test('the Lab prompt: the main prompt until one is written, then the Lab’s, with a revision per save', () => {
  const { pod, context } = portal();
  const { saveLabPrompt, labView } = pod._internals;
  context.currentThreadId = 'lab1';
  assert.equal(pod.systemPrompt('Main prompt'), 'Main prompt');
  assert.match(labView().promptNote, /main companion prompt/);
  assert.equal(saveLabPrompt('Lab prompt one'), 1);
  assert.equal(pod.systemPrompt('Main prompt'), 'Lab prompt one');
  assert.equal(saveLabPrompt('Lab prompt one'), 1, 'saving the same text is not a new revision');
  assert.equal(saveLabPrompt('Lab prompt two'), 2);
  assert.match(labView().promptNote, /revision 2/);
  context.currentThreadId = 'main1';
  assert.equal(pod.systemPrompt('Main prompt'), 'Main prompt', 'main chats keep their prompt');
});

// A chat of n exchanges, oldest first.
const chatOf = (n) => Array.from({ length: n }, (_, i) => [{ role: 'user', content: `u${i}` }, { role: 'assistant', content: `a${i}` }]).flat();
const firstUser = (messages) => messages.find((m) => m.role === 'user').content;

test('chunked trimming: the start stays put, then a whole chunk drops at once', () => {
  const { chunkedMessages } = portal().pod._internals;
  // At least 5 of your messages, dropping 7 at a time.
  const starts = [];
  for (let n = 1; n <= 20; n += 1) starts.push(firstUser(chunkedMessages(chatOf(n), 5, 7)));
  // 11 exchanges still start at u0 (a start at u6 isn't on a 7-boundary);
  // at 12 the start jumps to u7 and stays there until 19, then jumps to u14.
  assert.deepEqual(starts, [...Array(11).fill('u0'), ...Array(7).fill('u7'), 'u14', 'u14']);
  // Never fewer than the minimum.
  for (let n = 5; n <= 40; n += 1) assert.ok(chunkedMessages(chatOf(n), 5, 7).filter((m) => m.role === 'user').length >= 5);
});

test('chunked trimming: a message sent twice in a row counts once', () => {
  const { chunkedMessages } = portal().pod._internals;
  const messages = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'Are you there?' }, { role: 'user', content: 'Are you there?' }];
  assert.deepEqual(plain(chunkedMessages(messages, 5, 7)).map((m) => m.content), ['Hi', 'Hello', 'Are you there?']);
});

test('with the local model, chunked trimming picks the messages; with any other engine, Ellivien’s window does', async () => {
  const p = portal();
  await p.pod.refresh(); // the portal's engine is Azure
  const chat = chatOf(30);
  assert.deepEqual(plain(p.pod.liveMessages(chat, 10)), chat.slice(-10), 'Azure: exactly her window');
  assert.equal(p.pod.liveMessages(chat, 0).length, 60, '0 still sends everything');
  p.context.currentThreadId = 'lab1'; // the Lab's engine is the local model
  const sent = p.pod.liveMessages(chat, 10);
  assert.equal(firstUser(sent), 'u21', 'local: chunked, at least 5 of your messages, dropping 7');
  p.pod._internals.saveLocalWindow({ minUser: 10, windowChunk: 5 });
  assert.equal(firstUser(p.pod.liveMessages(chat, 10)), 'u20');
  assert.deepEqual(plain(p.pod._internals.labSettings()).minUser, 10, 'saved as the Lab’s own choice');
});

test('main chats have their own chunked-trimming choice (5, dropping 7, unless changed)', () => {
  const p = portal();
  assert.deepEqual(plain(p.pod._internals.localWindow()), { minUser: 5, windowChunk: 7 });
  p.pod._internals.saveLocalWindow({ minUser: 15 });
  assert.deepEqual(plain(p.pod._internals.localWindow()), { minUser: 15, windowChunk: 7 });
  p.context.currentThreadId = 'lab1';
  assert.deepEqual(plain(p.pod._internals.localWindow()), { minUser: 5, windowChunk: 7 }, 'the Lab keeps its own');
  p.pod._internals.saveLocalWindow({ minUser: 99, windowChunk: 3 });
  assert.deepEqual(plain(p.pod._internals.localWindow()), { minUser: 5, windowChunk: 7 }, 'only the offered sizes');
});

test('the chunked-trimming choices show only while the local model answers', async () => {
  const p = portal();
  await p.pod.refresh();
  assert.equal(p.pod._internals.windowView().shown, false, 'Azure: Ellivien’s Context window stays');
  p.context.currentThreadId = 'lab1';
  const view = p.pod._internals.windowView();
  assert.equal(view.shown, true);
  assert.deepEqual(plain(view.sizes.buttons.map((b) => b.label)), ['5', '10', '15', '20']);
  assert.deepEqual(plain(view.chunks.buttons.map((b) => b.label)), ['5', '7', '10']);
});

// ── The Lab's engine and speed tests ───────────────────────────────────────

test('a Lab message uses the Lab’s engine (local by default) and always streams', async () => {
  const p = portal();
  await p.pod.refresh();
  const { run, container } = replyIn(p, 'lab1');
  assert.equal(p.pod.replyStyle(), 'as-written');
  assert.equal(await run(), 'Hello from the Lab.');
  assert.equal(p.sent[0].engine, 'local');
  assert.ok(container.children.length >= 1);
});

test('a Lab reply records its setup and its speed (on by default in the Lab), with the local model’s numbers', async () => {
  const p = portal();
  await p.pod.refresh();
  p.pod._internals.saveLabPrompt('Lab prompt');
  p.context.currentThreadId = 'lab1';
  p.pod.liveMessages([], 10); // sendMessage() picks the messages first
  const { run, container } = replyIn(p, 'lab1');
  await run();
  const extras = plain(p.pod.replyExtras());
  assert.deepEqual(extras.labSetup, { engine: 'local', model: 'gemma-4-26b-a4b-it', promptRevision: 1, minUser: 5, windowChunk: 7, podVersion: p.pod.VERSION });
  assert.equal(extras.speedTest.engine, 'local');
  assert.equal(extras.speedTest.model, 'gemma-4-26b-a4b-it');
  assert.ok(extras.speedTest.firstWordMs >= 0 && extras.speedTest.totalMs >= extras.speedTest.firstWordMs);
  assert.deepEqual(extras.speedTest.local, { cached: 3415, uncached: 847, readMs: 3712, written: 167, writeMs: 6204 });
  assert.deepEqual(plain(p.pod.replyExtras()), {}, 'handed over once');
  const line = container.children.find((n) => n.className === 'escape-pod-speed');
  assert.match(line.textContent, /^⏱ First word \d+\.\d s · done \d+\.\d s · Gemma 4 26B-A4B\nLocal model: read 3\.7 s \(847 new, 3,415 cached\) · wrote 6\.2 s \(167 tokens, 26\.9\/s\)$/);
});

test('the Lab’s engine choice is saved on this device and doesn’t touch the main chats', async () => {
  const p = portal();
  await p.pod.refresh();
  p.pod._internals.saveLabSettings({ engine: 'azure' });
  assert.equal(JSON.parse(p.storage.map.get('escapePodLab')).engine, 'azure');
  await replyIn(p, 'lab1').run();
  assert.equal(p.sent[0].engine, 'azure');
  await replyIn(p, 'main1').run();
  assert.equal('engine' in p.sent[1], false, 'main chats send no engine; the saved choice decides');
});

test('on a basic portal the Lab uses the portal’s engine and says why', async () => {
  const p = portal({ canSwitch: false });
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  await replyIn(p, 'lab1').run();
  assert.equal('engine' in p.sent[0], false);
  assert.match(p.pod._internals.engineView({ lab: true }).note, /Password \+ KV/);
});

test('if the Lab can’t tell which engine to use, it says so instead of guessing', async () => {
  const p = portal({ engineReply: () => json(500, { error: 'store down' }) });
  const error = await replyIn(p, 'lab1').run().then(() => null, (e) => e);
  assert.equal(error.info.errorCode, 'lab_engine_unknown');
  assert.equal(p.sent.length, 0);
});

test('main chats have no speed tests: nothing is timed, and Replies is never locked by them', async () => {
  const p = portal();
  await p.pod.refresh();
  p.pod._internals.setSpeedTest(true); // ignored outside the Lab
  assert.equal(p.pod.replyStyle(), 'all-at-once');
  assert.equal(p.pod._internals.styleView().note, '');
  await replyIn(p, 'main1').run();
  assert.deepEqual(plain(p.pod.replyExtras()), {}, 'nothing recorded');
  p.context.currentThreadId = 'lab1';
  assert.equal(p.pod._internals.labSettings().speedTest, true, 'the Lab’s own switch is untouched');
});

test('a cut-off reply still gets its speed line, marked cut off', async () => {
  const p = portal({ engines: { local: async () => sse(chunk({ choices: [{ delta: { content: 'Half a ' } }] })) } });
  await p.pod.refresh();
  await replyIn(p, 'lab1').run();
  const speed = plain(p.pod.replyExtras()).speedTest;
  assert.equal(speed.failed, 'cut off');
  assert.match(p.pod._internals.formatSpeedTest(speed), /cut off after/);
});

// ── Names, exports and missing settings ────────────────────────────────────

test('model names read like people would say them', () => {
  const { prettyModelName } = portal().pod._internals;
  assert.equal(prettyModelName('gemma-4-26b-a4b-it'), 'Gemma 4 26B-A4B');
  assert.equal(prettyModelName('ministral-3-14b-instruct-2512'), 'Ministral 3 14B');
  assert.equal(prettyModelName('models/qwen3-32b-q4_k_m.gguf'), 'Qwen3 32B');
});

test('the speed-test export: a row per timed reply, averages, and the Lab setup', () => {
  const { speedTestMarkdown } = portal().pod._internals;
  const thread = {
    title: 'Gemma tries',
    lab: true,
    messages: [
      { role: 'user', content: 'Hello | there' },
      { role: 'assistant', content: 'Hi', speedTest: { firstWordMs: 1200, totalMs: 4800, engine: 'local', model: 'gemma-4-26b-a4b-it', local: { cached: 3415, uncached: 847, readMs: 3712, written: 167, writeMs: 6204 } }, labSetup: { engine: 'local', model: 'gemma-4-26b-a4b-it', promptRevision: 2, minUser: 5, windowChunk: 7 } },
      { role: 'user', content: 'And again' },
      { role: 'assistant', content: 'Hm', speedTest: { firstWordMs: 900, totalMs: 1200, engine: 'local', failed: 'cut off' }, labSetup: { engine: 'azure', model: 'gpt-4o', promptRevision: 2, contextWindow: 0 } }
    ]
  };
  const text = speedTestMarkdown(thread, new Date('2026-11-26T12:00:00Z'));
  assert.match(text, /^# Speed test: Gemma tries/);
  assert.match(text, /\| 1 \| Hello \\\| there \| Gemma 4 26B-A4B \| 1\.2 \| 4\.8 \| 3\.7 \| 6\.2 \| 167 \| 26\.9 \| 3,415 \| 847 \|/);
  assert.match(text, /\| 2 \| And again \| local model \| 0\.9 \| 1\.2 \(cut off\) \|/);
  assert.match(text, /Average: first word 1\.2 s, done 4\.8 s \(1 reply; 1 without a full reply, not counted\)\./);
  assert.match(text, /- From reply 1: engine local \(gemma-4-26b-a4b-it\), Lab prompt revision 2, chunked trimming: at least 5 of your messages, dropping 7 at a time/);
  assert.match(text, /- From reply 2: engine azure \(gpt-4o\), Lab prompt revision 2, context window: all messages/);
  assert.match(speedTestMarkdown({ title: 'x', messages: [] }), /No timed replies in this chat yet/);
});

test('engines that aren’t set up are named with what they’re missing', async () => {
  const p = portal();
  await p.pod.refresh();
  assert.deepEqual(plain(p.pod._internals.engineView().missing), [
    'OpenAI: not set up yet (missing OPENAI_API_KEY)',
    'Fine-tune: not set up yet (missing AZURE_FINETUNE_ENDPOINT, AZURE_FINETUNE_API_KEY)'
  ]);
});

// ── Lab chats named after the model ────────────────────────────────────────

test('a Lab chat is named after the local model on its first reply, numbered', async () => {
  const p = portal();
  await p.pod.refresh();
  p.threads.labOld = { id: 'labOld', title: 'Gemma 4 26B-A4B #1', lab: true, messages: [], updated: 1 };
  p.threads.lab1.title = 'Hi';
  await replyIn(p, 'lab1').run();
  assert.equal(p.threads.lab1.title, 'Gemma 4 26B-A4B #2');
  // A later reply doesn't rename it, even if it was renamed by hand.
  p.threads.lab1.messages.push({ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' });
  p.threads.lab1.title = 'My test';
  await replyIn(p, 'lab1').run();
  assert.equal(p.threads.lab1.title, 'My test');
});

test('Lab chats on other engines, and main chats, keep their usual titles', async () => {
  const p = portal();
  await p.pod.refresh();
  p.pod._internals.saveLabSettings({ engine: 'azure' });
  p.threads.lab1.title = 'Hi';
  await replyIn(p, 'lab1').run();
  assert.equal(p.threads.lab1.title, 'Hi');
  p.threads.main1.title = 'Main';
  await replyIn(p, 'main1').run();
  assert.equal(p.threads.main1.title, 'Main');
});

test('the Lab has its own Replies choice: As it’s written unless changed, locked while speed tests are on', () => {
  const p = portal();
  const { styleView, setSpeedTest } = p.pod._internals;
  p.context.currentThreadId = 'lab1';
  assert.equal(p.pod.replyStyle(), 'as-written');
  p.pod.setReplyStyle('all-at-once');
  assert.equal(p.pod.replyStyle(), 'as-written', 'speed tests are on in the Lab by default');
  assert.equal(styleView().note, 'Speed test mode is on, so replies stream.');
  setSpeedTest(false);
  p.pod.setReplyStyle('all-at-once');
  assert.equal(p.pod.replyStyle(), 'all-at-once');
  assert.equal(JSON.parse(p.storage.map.get('escapePodLab')).replyStyle, 'all-at-once', 'saved as the Lab’s own');
  p.context.currentThreadId = 'main1';
  assert.equal(p.pod.replyStyle(), 'all-at-once', 'main chats keep their own (All at once by default)');
  p.pod.setReplyStyle('as-written');
  p.context.currentThreadId = 'lab1';
  assert.equal(p.pod.replyStyle(), 'all-at-once', 'changing main chats doesn’t change the Lab');
});

test('All at once in the Lab: still the Lab’s engine through the stream route, shown when finished', async () => {
  const p = portal();
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  p.pod._internals.setSpeedTest(false);
  p.pod.setReplyStyle('all-at-once');
  const { run, container } = replyIn(p, 'lab1');
  assert.equal(await run(), 'Hello from the Lab.');
  assert.equal(p.sent[0].engine, 'local');
  assert.equal(container.children.filter((n) => n.className === 'message assistant').length, 1);
  assert.deepEqual(plain(p.pod.replyExtras()).speedTest, undefined, 'speed tests off: nothing timed');
});

// ── The MemFrags switch ────────────────────────────────────────────────────

test('without MemFrags connected there’s no MemFrags switch, and Lab messages say nothing about it', async () => {
  const p = portal();
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  assert.equal(p.pod._internals.memfragsView().shown, false);
  await replyIn(p, 'lab1').run();
  assert.equal('memfrags' in p.sent[0], false);
  assert.equal('memfrags' in plain(p.pod.replyExtras()).labSetup, false);
});

test('with MemFrags connected: the Lab’s switch is on by default, and off leaves fragments out of Lab replies only', async () => {
  const storage = fakeStorage();
  const p = portal({ memfrags: true, storage });
  await p.pod.refresh();
  p.context.currentThreadId = 'lab1';
  const view = plain(p.pod._internals.memfragsView());
  assert.equal(view.shown, true);
  assert.deepEqual(view.buttons.map((b) => [b.label, b.selected]), [['Off', false], ['On', true]]);
  await replyIn(p, 'lab1').run();
  assert.equal('memfrags' in p.sent[0], false, 'on: nothing extra sent');
  assert.equal(plain(p.pod.replyExtras()).labSetup.memfrags, true);

  p.pod._internals.setMemfrags(false);
  assert.equal(JSON.parse(storage.getItem('escapePodLab')).memfrags, false, 'saved on this device');
  assert.match(p.pod._internals.memfragsView().note, /without MemFrags\. Your main chats still use them/);
  await replyIn(p, 'lab1').run();
  assert.equal(p.sent[1].memfrags, false);
  assert.equal(plain(p.pod.replyExtras()).labSetup.memfrags, false);

  await replyIn(p, 'main1').run();
  assert.equal('memfrags' in p.sent[2], false, 'main chats always use MemFrags');
  p.pod._internals.setMemfrags(true);
  assert.equal(p.pod._internals.labSettings().memfrags, false, 'can’t be changed from a main chat');
});

test('the speed-test export notes whether MemFrags was on', () => {
  const { speedTestMarkdown } = portal().pod._internals;
  const text = speedTestMarkdown({
    title: 'x',
    lab: true,
    messages: [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b', labSetup: { engine: 'local', promptRevision: 0, minUser: 5, windowChunk: 7, memfrags: false } },
      { role: 'user', content: 'c' },
      { role: 'assistant', content: 'd', labSetup: { engine: 'local', promptRevision: 0, minUser: 5, windowChunk: 7, memfrags: true } }
    ]
  });
  assert.match(text, /- From reply 1: engine local, main prompt, chunked trimming: at least 5 of your messages, dropping 7 at a time, MemFrags off/);
  assert.match(text, /- From reply 2: .*, MemFrags on/);
});

// ── A fresh device restoring from the cloud ────────────────────────────────

test('a fresh device that restored a Lab chat as its newest opens the main chats instead', async () => {
  const { pod, context, threads } = portal();
  threads.lab1.updated = 99; // the newest chat is a Lab chat, as a cloud restore can pick
  context.currentThreadId = 'lab1';
  pod.afterRender();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(context.currentThreadId, 'main1');
  assert.equal(pod.inLab(), false);
});

test('a device that has used the Lab stays in the Lab on reload', async () => {
  for (const used of [{ escapePodSide: 'lab' }, { escapePodLab: '{}' }, { escapePodLabPrompt: 'x' }]) {
    const { pod, context } = portal({ storage: fakeStorage(used) });
    context.currentThreadId = 'lab1';
    pod.afterRender();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(context.currentThreadId, 'lab1', JSON.stringify(used));
  }
});

test('the side this device shows is remembered', async () => {
  const storage = fakeStorage();
  const { pod, context } = portal({ storage });
  pod.afterRender();
  assert.equal(storage.map.get('escapePodSide'), 'main');
  context.currentThreadId = 'lab1';
  pod.afterRender();
  assert.equal(storage.map.get('escapePodSide'), 'lab');
});

test('with no main chat at all, a fresh device stays on the Lab chat it restored', async () => {
  const { pod, context, threads } = portal();
  delete threads.main1;
  context.currentThreadId = 'lab1';
  pod.afterRender();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(context.currentThreadId, 'lab1');
});

test('a Lab chat opened just after the password is entered gets the Lab’s controls', async () => {
  // Behind the password screen: the page has no chat open yet, so the
  // controls are drawn for the main side.
  const context = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    Date,
    Math,
    localStorage: fakeStorage({ escapePodSide: 'lab' }),
    fetch: async () => json(200, status('azure')),
    threads: {},
    currentThreadId: null
  };
  vm.runInNewContext(SCRIPT, context);
  const pod = context.EscapePod;
  await pod.refresh();
  assert.equal(pod._internals.state.drawnSide, 'main');
  // The password goes in, and her page opens the last chat: a Lab chat.
  context.threads = {
    main1: { id: 'main1', title: 'Main', messages: [], updated: 1 },
    lab1: { id: 'lab1', title: 'Lab chat', lab: true, messages: [], updated: 2 }
  };
  context.currentThreadId = 'lab1';
  pod.afterRender();
  assert.equal(pod.inLab(), true);
  assert.equal(pod._internals.state.drawnSide, 'lab', 'the controls are drawn again, for the Lab');
  // Drawing the same chat again doesn't redraw them for nothing.
  const before = pod._internals.state.drawnSide;
  pod.afterRender();
  assert.equal(pod._internals.state.drawnSide, before);
});
