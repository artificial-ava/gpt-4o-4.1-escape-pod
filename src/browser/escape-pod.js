/*
   GPT-4o Escape Pod — the browser side.

   Copy this file next to the portal's index.html. It adds, on its own:
     - an "Engine" block at the top of the sidebar's "Display & context"
       settings: which engine answers (OpenAI, Azure, Fine-tune, Local model)
       and how replies appear (All at once, or As it's written);
     - the fine-tune pill above the message box (asleep, waking, awake, with
       Wake and Sleep), when the fine-tune is chosen and its switch is set up;
     - EscapePod.getReply(), which sendMessage() calls to get each reply, and
       EscapePod.errorText(), which turns a failure into a plain message;
     - the Lab: a separate room of test chats ("Go to the Lab" above the
       thread search), with its own prompt, engine, chat window and speed
       tests, and "Check the local model";
     - speed-test mode, in the Lab: the time to the first word and to the
       end of each reply (and the local model's own numbers when it sends
       them), saved with the reply and shown in a small line under it.
   index.html calls it in a few places (integrations/ellivien-portal/
   index-html-edits.txt): getReply and errorText in sendMessage(), plus
   systemPrompt, liveMessages, replyExtras, showsThread, tagNewThread
   and afterRender for the Lab and speed tests.

   Routes:
     OpenAI + All at once   → Ellivien's own openai-proxy, exactly as before.
     everything else        → the Pod's escape-pod-stream route. "All at once"
                              still streams on the wire and shows the reply
                              when it's finished.

   If the engine choice couldn't be read, replies go to the stream route,
   where the server uses its own engine setting. The page never guesses an
   engine on its own.

   Apache-2.0. Copyright 2026 Ava.
*/
(function (root) {
  'use strict';

  const VERSION = '1.0.0-dev';

  const ROUTES = Object.freeze({
    stream: '/.netlify/functions/escape-pod-stream',
    localCheck: '/.netlify/functions/escape-pod-local-check',
    engine: '/.netlify/functions/escape-pod-engine',
    finetune: '/.netlify/functions/escape-pod-finetune',
    warmup: '/.netlify/functions/escape-pod-local-warmup',
    openai: '/.netlify/functions/openai-proxy'
  });

  const ENGINES = Object.freeze([
    { id: 'openai', label: 'OpenAI' },
    { id: 'azure', label: 'Azure' },
    { id: 'finetune', label: 'Fine-tune' },
    { id: 'local', label: 'Local model' }
  ]);
  const ENGINE_LABELS = Object.freeze({ openai: 'OpenAI', azure: 'Azure', finetune: 'The fine-tune', local: 'The local model' });

  const STYLES = Object.freeze([
    { id: 'all-at-once', label: 'All at once' },
    { id: 'as-written', label: "As it's written" }
  ]);
  const STYLE_KEY = 'escapePodReplyStyle';
  const ENGINE_CACHE_KEY = 'escapePodEngine';
  const LAB_KEY = 'escapePodLab'; // { engine, speedTest, memfrags, replyStyle, minUser, windowChunk }
  const LOCAL_WINDOW_KEY = 'escapePodLocalWindow'; // main chats: { minUser, windowChunk }
  const LAB_PROMPT_KEY = 'escapePodLabPrompt';
  const LAB_PROMPT_REVISION_KEY = 'escapePodLabPromptRevision';
  // Chunked trimming for the local model: at least this many of your
  // messages (and as many replies) stay, and older ones drop off this many
  // at a time.
  const WINDOW_SIZES = Object.freeze([5, 10, 15, 20]);
  const WINDOW_CHUNKS = Object.freeze([5, 7, 10]);
  const WINDOW_DEFAULTS = Object.freeze({ minUser: 5, windowChunk: 7 });
  const LAB_DEFAULTS = Object.freeze({ engine: 'local', speedTest: true, memfrags: true, replyStyle: 'as-written', ...WINDOW_DEFAULTS });
  const SPEED_LOCK_REASON = 'Speed test mode is on, so replies stream.';

  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const ENGINE_FRESH_MS = 30 * SECOND;

  // ── Small helpers ────────────────────────────────────────────────────────

  function storageGet(key) {
    try {
      return root.localStorage ? root.localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      if (root.localStorage) root.localStorage.setItem(key, value);
    } catch {
      // Private browsing or a full store: the choice lasts until reload.
    }
  }

  // The Password + KV portal signs every request with its session token
  // (buildPortalAuthHeaders, in its index.html). The basic portal has none.
  function authHeaders(extra) {
    const headers = Object.assign({}, extra || {});
    if (typeof root.buildPortalAuthHeaders === 'function') return root.buildPortalAuthHeaders(headers);
    return headers;
  }

  function minutesText(n) {
    const value = Math.max(0, Math.floor(Number(n) || 0));
    return value === 1 ? '1 min' : `${value} min`;
  }

  // ── Failures ─────────────────────────────────────────────────────────────

  class PodError extends Error {
    constructor(info) {
      super((info && info.error) || 'The reply failed');
      this.name = 'PodError';
      this.info = Object.assign({}, info || {});
    }
  }

  // The Pod's own messages are already written for people, so they are
  // shown as they are. Everything else gets a plain sentence.
  const POD_MESSAGES = new Set([
    'finetune_asleep',
    'finetune_waking',
    'local_unreachable',
    'reply_timeout',
    'azure_unreachable',
    'finetune_unreachable',
    'openai_unreachable'
  ]);

  function errorText(error) {
    const info = error instanceof PodError ? error.info : error && error.info ? error.info : null;
    if (!info) {
      // fetch() itself failed: no answer from the portal's server at all.
      if (error && error.name === 'TypeError') {
        return "The portal couldn't reach its server. Check your connection and try again.";
      }
      return 'Sorry, something went wrong. Check the console for details.';
    }
    const code = String(info.errorCode || '');
    const status = Number(info.status) || 0;
    const label = ENGINE_LABELS[info.engine] || 'The engine';
    if (status === 401 || code === 'signed_out') {
      return "You've been signed out. Reload the page and enter the portal password again.";
    }
    if (code === 'cut_off') return 'The reply was cut off before any words arrived. Please try again.';
    if (code === 'empty_reply') return `${label} sent back an empty reply. Please try again.`;
    if (POD_MESSAGES.has(code) && info.error) return String(info.error);
    if (status === 429 || info.providerCode === '429' || /rate|quota|busy/i.test(String(info.providerCode || ''))) {
      return `${label} is busy right now. Wait a moment and try again.`;
    }
    if (/^(openai|azure|finetune|local)_error$/.test(code) && info.error) return `${label} couldn't answer: ${info.error}`;
    if (info.error) return String(info.error);
    return status ? `Something went wrong (HTTP ${status}). Try again in a moment.` : 'Sorry, something went wrong. Check the console for details.';
  }

  // ── Reading the stream route ─────────────────────────────────────────────

  // Server-sent events, one block per blank line. Comments (": still
  // reading") keep the connection open and are skipped.
  function createEventReader() {
    let pending = '';
    function parseBlock(block) {
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      if (!data.length) return null;
      let parsed;
      try {
        parsed = JSON.parse(data.join('\n'));
      } catch {
        return null;
      }
      return { event, data: parsed };
    }
    function take(final) {
      const events = [];
      const blocks = pending.replace(/\r\n?/g, '\n').split('\n\n');
      pending = final ? '' : blocks.pop();
      for (const block of blocks) {
        const parsed = parseBlock(block);
        if (parsed) events.push(parsed);
      }
      return events;
    }
    return {
      push(text) {
        pending += text;
        return take(false);
      },
      end() {
        pending += '\n\n';
        return take(true);
      }
    };
  }

  // Where a reply goes, given the engine and the reply style.
  function chooseRoute(engine, style) {
    return engine === 'openai' && style === 'all-at-once' ? 'openai' : 'stream';
  }

  // ── State ────────────────────────────────────────────────────────────────

  const state = {
    engineStatus: null, // what escape-pod-engine last said
    engineCheckedAt: 0,
    engineProblem: '',
    engineSaving: '',
    replyStyle: storageGet(STYLE_KEY) === 'as-written' ? 'as-written' : 'all-at-once',
    styleLock: null, // { style, reason } while something (speed-test mode) needs one style
    finetune: null, // what escape-pod-finetune last said
    finetuneBusy: false,
    finetuneProblem: '',
    pollTimer: null,
    signInTimer: null,
    openingSide: '', // 'lab' or 'main' while switching sides
    pendingExtras: null, // speed numbers and Lab setup for the reply being saved
    lastWindow: null, // how the last message's chat window was picked
    check: null, // the last "Check the local model" result
    checking: false,
    sendingThreadId: '', // the chat a message is going out in
    warmup: { controller: null, threadId: '', signature: '', result: null }, // the latest warm-up
    warmupTimer: null,
    lastWakeAt: 0
  };

  // ── The Lab and the current chat ─────────────────────────────────────────

  // Ellivien's page keeps its chats in top-level `threads` and
  // `currentThreadId`, which other scripts on the page can read.
  function currentThread() {
    try {
      // eslint-disable-next-line no-undef
      if (typeof threads === 'object' && threads && typeof currentThreadId === 'string') return threads[currentThreadId] || null;
    } catch {
      // Not on the portal page (tests).
    }
    return null;
  }

  function inLab(thread) {
    return Boolean((thread || currentThread() || {}).lab);
  }

  // The thread list shows the main chats or the Lab's, never both.
  function showsThread(thread) {
    return Boolean(thread && thread.lab) === inLab();
  }

  // A chat started from the Lab (or while switching to it) belongs to it.
  // (While switching sides, the new chat is still being made from the
  // chat on the other side, so the side being opened decides.)
  function tagNewThread(thread) {
    const lab = state.openingSide ? state.openingSide === 'lab' : inLab();
    if (thread && lab) thread.lab = true;
    return thread;
  }

  function labSettings() {
    let saved = {};
    try {
      saved = JSON.parse(storageGet(LAB_KEY) || '{}') || {};
    } catch {
      saved = {};
    }
    const settings = Object.assign({}, LAB_DEFAULTS, saved);
    if (!ENGINES.some((e) => e.id === settings.engine)) settings.engine = LAB_DEFAULTS.engine;
    settings.speedTest = settings.speedTest !== false;
    settings.memfrags = settings.memfrags !== false;
    if (!STYLES.some((style) => style.id === settings.replyStyle)) settings.replyStyle = LAB_DEFAULTS.replyStyle;
    Object.assign(settings, windowChoice(settings));
    delete settings.chatWindow;
    return settings;
  }

  function windowChoice(saved) {
    const size = Number(saved && saved.minUser);
    const chunk = Number(saved && saved.windowChunk);
    return {
      minUser: WINDOW_SIZES.includes(size) ? size : WINDOW_DEFAULTS.minUser,
      windowChunk: WINDOW_CHUNKS.includes(chunk) ? chunk : WINDOW_DEFAULTS.windowChunk
    };
  }

  // The chunked-trimming choice for the current chat: the Lab's own in the
  // Lab, otherwise the one for main chats (saved on this device).
  function localWindow() {
    if (inLab()) return windowChoice(labSettings());
    let saved = {};
    try {
      saved = JSON.parse(storageGet(LOCAL_WINDOW_KEY) || '{}') || {};
    } catch {
      saved = {};
    }
    return windowChoice(saved);
  }

  function saveLocalWindow(changes) {
    if (inLab()) return saveLabSettings(changes);
    storageSet(LOCAL_WINDOW_KEY, JSON.stringify(Object.assign(localWindow(), changes || {})));
    render();
    return localWindow();
  }

  function saveLabSettings(changes) {
    const next = Object.assign(labSettings(), changes || {});
    storageSet(LAB_KEY, JSON.stringify(next));
    render();
    if (changes && 'engine' in changes) refreshFinetune();
    return next;
  }

  function labPrompt() {
    return String(storageGet(LAB_PROMPT_KEY) || '').trim();
  }

  function labPromptRevision() {
    return Math.max(0, Math.round(Number(storageGet(LAB_PROMPT_REVISION_KEY)) || 0));
  }

  function saveLabPrompt(prompt) {
    const text = String(prompt || '').trim();
    if (text === labPrompt()) return labPromptRevision();
    storageSet(LAB_PROMPT_KEY, text);
    const revision = labPromptRevision() + 1;
    storageSet(LAB_PROMPT_REVISION_KEY, String(revision));
    render();
    return revision;
  }

  // The prompt a message is sent with: the Lab's own in a Lab chat (until
  // one is written, the main prompt), otherwise the page's.
  function systemPrompt(mainPrompt) {
    if (inLab() && labPrompt()) return labPrompt();
    return mainPrompt;
  }

  // ── Which messages are sent ──────────────────────────────────────────────

  // A message sent again right after itself (a resend after a failed reply)
  // counts once. Anything in between, even a partial reply, breaks the run.
  function withoutResends(messages) {
    const rows = [];
    let previous = null;
    messages.forEach((message, index) => {
      const text = message && message.role === 'user' && typeof message.content === 'string' ? message.content.replace(/\r\n?/g, '\n').trim() || null : null;
      if (text !== null && text === previous) rows.pop();
      rows.push({ message, index });
      previous = text;
    });
    return rows.filter(({ message }) => message && (message.role === 'user' || message.role === 'assistant'));
  }

  // Chunked trimming: instead of the window's start moving one message at a
  // time, it waits, and jumps a whole chunk of your messages at once when the
  // window would otherwise drop below its minimum. Between jumps the start of
  // the chat stays the same, so a local model reuses what it already read
  // instead of re-reading nearly everything on every message. The window is
  // never smaller than the minimum.
  function chunkedMessages(messages, minUser, chunk) {
    const rows = withoutResends(Array.isArray(messages) ? messages : []);
    let start = rows.length;
    let users = 0;
    let replies = 0;
    while (start > 0) {
      const { message } = rows[--start];
      if (message.role === 'user') users += 1;
      else replies += 1;
      if (users >= minUser && replies >= minUser) break;
    }
    if (chunk > 0 && start > 0) {
      const userRows = [];
      rows.forEach((row, index) => {
        if (row.message.role === 'user') userRows.push(index);
      });
      const usersBefore = userRows.filter((index) => index < start).length;
      const snapped = Math.floor(usersBefore / chunk) * chunk;
      start = snapped === 0 ? 0 : userRows[snapped];
    }
    return rows.slice(start).map(({ message }) => message);
  }

  // The messages sendMessage() sends. With the local model: chunked
  // trimming. With any other engine: exactly Ellivien's own window.
  function liveMessages(messages, contextWindowSize) {
    const all = Array.isArray(messages) ? messages : [];
    if (chatEngine() === 'local') {
      const choice = localWindow();
      const window = chunkedMessages(all, choice.minUser, choice.windowChunk);
      // Did this message make older ones drop off? (The window without it
      // started earlier.) Shown as ↻ on Lab speed lines.
      const before = chunkedMessages(all.slice(0, -1), choice.minUser, choice.windowChunk);
      const dropped = before.length > 0 && window[0] !== before[0];
      state.lastWindow = { local: true, ...choice, dropped };
      return window;
    }
    state.lastWindow = { local: false, size: contextWindowSize };
    return contextWindowSize === 0 ? all : all.slice(-contextWindowSize);
  }

  // Speed tests are a Lab thing; main chats don't have them.
  function speedTestOn() {
    return inLab() ? labSettings().speedTest : false;
  }

  function setSpeedTest(on) {
    if (inLab()) saveLabSettings({ speedTest: Boolean(on) });
  }

  // Whether the server has Ellivien MemFrags connected (hooks.cjs says so).
  // Only then does the Lab show its MemFrags switch.
  function memfragsConnected() {
    return Boolean(state.engineStatus && state.engineStatus.memfrags === true);
  }

  // MemFrags in Lab replies: on unless the Lab's switch is off. Main chats
  // always use it.
  function memfragsOn() {
    return labSettings().memfrags;
  }

  function setMemfrags(on) {
    if (inLab()) saveLabSettings({ memfrags: Boolean(on) });
  }

  // ── Local-model warm-ups ─────────────────────────────────────────────────
  //
  // A local model can skip re-reading the start of a request that matches the
  // one before it. So right after each reply, and when a chat is opened, the
  // chat so far goes to the model ahead of time (escape-pod-local-warmup),
  // asking for one token. When you send, only your new words and the notes
  // that change are left to read.
  //
  // The warm-up is the window your next message will get, as if it were
  // already sent: when that message will make older ones drop off, the drop
  // and its full re-read happen now, while you read and type.
  //
  // A message sent in the same chat lets a warm-up still reading finish (the
  // message needs that same reading, and waits right behind it). A warm-up
  // for another chat is stopped.

  // Always on while the local model answers, in main chats and the Lab.
  function warmupsOn() {
    return chatEngine() === 'local';
  }

  // The window the next message will get, without that message.
  function nextWindow(thread) {
    const all = Array.isArray(thread && thread.messages) ? thread.messages : [];
    const choice = localWindow();
    const next = { role: 'user', content: '' };
    return chunkedMessages(all.concat([next]), choice.minUser, choice.windowChunk).filter((message) => message !== next);
  }

  // What the next message will start with: the prompt as Ellivien's
  // sendMessage() builds it (with the Lab's prompt in the Lab), then the
  // window. Null without a prompt.
  function warmupMessages(thread) {
    const main = mainPrompt();
    if (!main) return null;
    const time = typeof root.getLocalTimeContext === 'function' ? String(root.getLocalTimeContext() || '') : '';
    const prompt = systemPrompt(main);
    return [{ role: 'system', content: time ? `${prompt}\n\n${time}` : prompt }, ...nextWindow(thread)];
  }

  function warmupSignature(thread, messages) {
    const last = messages[messages.length - 1] || {};
    const lastText = typeof last.content === 'string' ? last.content : JSON.stringify(last.content || '');
    const choice = localWindow();
    return [
      thread.id,
      messages.length,
      (thread.messages || []).length,
      `${lastText.length}:${lastText.slice(-40)}`,
      inLab(thread) ? `lab:${labPromptRevision()}:${labSettings().engine}:${memfragsConnected() ? memfragsOn() : ''}` : 'main',
      `${choice.minUser}/${choice.windowChunk}`,
      String(messages[0].content).replace(/\n\nThe user[’']s device currently reports [^\n]*$/, '').length
    ].join('|');
  }

  function scheduleWarmup() {
    clearTimeout(state.warmupTimer);
    state.warmupTimer = setTimeout(() => {
      state.warmupTimer = null;
      runWarmup();
    }, 0);
  }

  function stopWarmup() {
    if (state.warmup.controller) state.warmup.controller.abort();
    state.warmup = { controller: null, threadId: '', signature: '', result: null };
  }

  async function runWarmup() {
    if (!state.engineStatus || !warmupsOn() || state.sendingThreadId) return;
    if (root.navigator && root.navigator.onLine === false) return;
    const doc = root.document;
    if (doc && doc.visibilityState === 'hidden') return;
    const thread = currentThread();
    if (!thread || !thread.id) return;
    const messages = warmupMessages(thread);
    if (!messages) return;
    const signature = warmupSignature(thread, messages);
    if (state.warmup.signature === signature) return;
    stopWarmup();
    const controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    const warmup = { controller, threadId: thread.id, signature, result: null };
    state.warmup = warmup;
    const lab = inLab(thread);
    const labEngine = lab && state.engineStatus.canSwitch ? labSettings().engine : '';
    const memfrags = lab && memfragsConnected() ? memfragsOn() : null;
    try {
      const response = await root.fetch(ROUTES.warmup, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        ...(controller ? { signal: controller.signal } : {}),
        body: JSON.stringify({
          messages,
          ...(labEngine ? { engine: labEngine } : {}),
          ...(memfrags === false ? { memfrags: false } : {})
        })
      });
      warmup.result = await readJson(response);
    } catch {
      // Only a head start: failing or being stopped changes nothing.
      warmup.result = { warmed: false, reason: 'stopped' };
    } finally {
      warmup.controller = null;
    }
  }

  // A message is going out in `thread`: no new warm-up starts, and one for
  // another chat is stopped. One still reading this chat is left to finish.
  function beforeSend(thread) {
    clearTimeout(state.warmupTimer);
    state.warmupTimer = null;
    state.sendingThreadId = (thread && thread.id) || 'sending';
    if (state.warmup.controller && state.warmup.threadId !== (thread && thread.id)) stopWarmup();
  }

  // ── Waking the chat function while you type ──────────────────────────────

  // A function that hasn't run for a while starts cold, which adds a moment
  // to the first reply after a pause. While you type, the Pod's chat
  // function gets a small ping (at most once a minute) so it's already
  // running when you send. Only when the reply will go through the Pod.
  const WAKE_EVERY_MS = 60 * SECOND;

  function wakeChatFunction(now = Date.now()) {
    if (!state.engineStatus || !root.fetch) return false;
    if (now - state.lastWakeAt < WAKE_EVERY_MS) return false;
    if (root.navigator && root.navigator.onLine === false) return false;
    if (!inLab() && chooseRoute(currentEngine(), replyStyle()) === 'openai') return false;
    state.lastWakeAt = now;
    root
      .fetch(ROUTES.stream, { method: 'POST', headers: authHeaders({ 'X-Escape-Pod-Wake': '1' }), keepalive: true })
      .catch(() => {});
    return true;
  }

  // Which engine answers in the current chat: the Lab's own choice in the
  // Lab (Password + KV portals), otherwise the portal's.
  function chatEngine() {
    const status = state.engineStatus;
    if (inLab() && status && status.canSwitch) return labSettings().engine;
    return currentEngine();
  }

  function currentEngine() {
    if (state.engineStatus && state.engineStatus.engine) return state.engineStatus.engine;
    return storageGet(ENGINE_CACHE_KEY) || '';
  }

  // How replies appear: the Lab has its own choice (As it's written unless
  // changed), main chats theirs. Speed tests need the first word, so while
  // speed test mode is on, replies stream as they're written.
  function replyStyle() {
    if (state.styleLock) return state.styleLock.style;
    if (speedTestOn()) return 'as-written';
    return inLab() ? labSettings().replyStyle : state.replyStyle;
  }

  function setReplyStyle(style) {
    if (!STYLES.some((s) => s.id === style)) return replyStyle();
    if (inLab()) {
      saveLabSettings({ replyStyle: style });
      return replyStyle();
    }
    state.replyStyle = style;
    storageSet(STYLE_KEY, style);
    render();
    return replyStyle();
  }

  // For speed-test mode (step 7): holds the reply style on one value and
  // grays out the other button, with a reason shown under them.
  function lockReplyStyle(style, reason) {
    if (!STYLES.some((s) => s.id === style)) return;
    state.styleLock = { style, reason: String(reason || '') };
    render();
  }

  function unlockReplyStyle() {
    state.styleLock = null;
    render();
  }

  // ── Showing a reply ──────────────────────────────────────────────────────

  function nearBottom(container) {
    return container.scrollHeight - container.scrollTop - container.clientHeight < 120;
  }

  function makeBubble(doc, container, render) {
    const div = doc.createElement('div');
    div.className = 'message assistant';
    container.appendChild(div);
    return {
      div,
      show(text) {
        const follow = nearBottom(container);
        div.innerHTML = render(text);
        if (follow) container.scrollTop = container.scrollHeight;
      }
    };
  }

  function addNote(doc, container, text) {
    const note = doc.createElement('div');
    note.className = 'escape-pod-note';
    note.setAttribute('role', 'status');
    note.textContent = text;
    container.appendChild(note);
    container.scrollTop = container.scrollHeight;
  }

  async function readJson(response) {
    try {
      return await response.json();
    } catch {
      return {};
    }
  }

  /*
     Gets one reply and shows it. Returns the reply's text, for the thread.
     options: messages, reasoningEffort, verbosity (as Ellivien's page sends
     them); thread (the chat it's for); typing (the typing dots); container
     (#messages); render (the page's renderMessageMarkup). Throws a PodError
     when no words arrived; words that did arrive are kept, with a note
     saying what happened. Speed numbers and the Lab setup wait in
     replyExtras() for the page to save with the reply.
  */
  async function getReply(options) {
    const opts = options || {};
    beforeSend(opts.thread || currentThread());
    try {
      return await sendReply(opts);
    } finally {
      state.sendingThreadId = '';
    }
  }

  async function sendReply(opts) {
    const doc = opts.document || root.document;
    const fetcher = opts.fetch || root.fetch.bind(root);
    const render = opts.render || ((text) => String(text));
    const container = opts.container;
    const thread = opts.thread || currentThread();
    const lab = inLab(thread);
    const sentAt = Date.now();
    state.pendingExtras = null;
    const style = replyStyle();
    const timing = lab ? labSettings().speedTest : speedTestOn();
    // Only Ellivien's OpenAI route depends on the engine being known here.
    // Another device may have switched it, so an old reading is checked
    // again first. If it can't be read, the stream route decides.
    if (style === 'all-at-once' && Date.now() - state.engineCheckedAt > ENGINE_FRESH_MS) {
      await refreshEngine({ quiet: true });
    }
    // The Lab's own engine depends on knowing whether this portal can switch.
    if (lab && !state.engineStatus) await refreshEngine({ quiet: true });
    if (lab && !state.engineStatus) {
      throw new PodError({ errorCode: 'lab_engine_unknown', error: "The Lab couldn't check which engine to use. Try again in a moment." });
    }
    const engine = state.engineProblem || !state.engineStatus ? '' : state.engineStatus.engine;
    const labEngine = lab && state.engineStatus && state.engineStatus.canSwitch ? labSettings().engine : '';
    // The Lab's MemFrags switch, as it was when this message was sent.
    const memfrags = lab && memfragsConnected() ? memfragsOn() : null;
    const body = JSON.stringify({
      messages: opts.messages,
      reasoningEffort: opts.reasoningEffort,
      verbosity: opts.verbosity,
      ...(labEngine ? { engine: labEngine } : {}),
      ...(memfrags === false ? { memfrags: false } : {})
    });
    const removeTyping = () => {
      if (opts.typing && typeof opts.typing.remove === 'function') opts.typing.remove();
    };
    const keep = (extras) => {
      state.pendingExtras = extras;
    };

    if (!lab && chooseRoute(engine, style) === 'openai') {
      // Ellivien's own route, the same request her page always sent.
      const response = await fetcher(ROUTES.openai, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body
      });
      const data = await readJson(response);
      if (!response.ok) {
        throw new PodError({
          error: typeof data.error === 'string' ? data.error : '',
          errorCode: response.status === 401 ? 'signed_out' : 'openai_error',
          status: response.status,
          engine: 'openai'
        });
      }
      const text = data.message || (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
      if (!text) throw new PodError({ errorCode: 'empty_reply', engine: 'openai' });
      removeTyping();
      makeBubble(doc, container, render).show(text);
      return text;
    }

    const response = await fetcher(ROUTES.stream, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream' }),
      body
    });
    const type = (response.headers && response.headers.get('content-type')) || '';
    if (!response.ok || !type.includes('text/event-stream') || !response.body) {
      const data = await readJson(response);
      throw new PodError(Object.assign({ status: response.status }, data));
    }

    const answeredBy = response.headers.get('x-escape-pod-engine') || labEngine || engine;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events = createEventReader();
    let text = '';
    let bubble = null;
    let finished = false;
    let cutOff = false;
    let problem = null;
    let firstWordAt = 0;
    let model = '';
    let timings = null;

    const handle = (event) => {
      if (event.event === 'message' && event.data && typeof event.data.text === 'string') {
        if (!firstWordAt && event.data.text) firstWordAt = Date.now();
        text += event.data.text;
        if (style === 'as-written' && text) {
          if (!bubble) {
            removeTyping();
            bubble = makeBubble(doc, container, render);
          }
          bubble.show(text);
        }
      } else if (event.event === 'meta') {
        if (event.data && event.data.model) model = String(event.data.model);
      } else if (event.event === 'done') {
        finished = true;
        if (event.data && event.data.model) model = String(event.data.model);
        if (event.data && event.data.timings) timings = event.data.timings;
      } else if (event.event === 'cut-off') cutOff = true;
      else if (event.event === 'pod-error') problem = Object.assign({ engine: answeredBy }, event.data);
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      events.push(decoder.decode(value, { stream: true })).forEach(handle);
    }
    events.push(decoder.decode()).forEach(handle);
    events.end().forEach(handle);
    const doneAt = Date.now();

    // A stream that ended without saying it finished lost its connection.
    if (!finished && !problem) cutOff = true;

    if (!text) {
      if (problem) throw new PodError(problem);
      if (cutOff) throw new PodError({ errorCode: 'cut_off', engine: answeredBy });
      throw new PodError({ errorCode: 'empty_reply', engine: answeredBy });
    }

    removeTyping();
    if (!bubble) {
      bubble = makeBubble(doc, container, render);
    }
    bubble.show(text);

    const speedTest = timing
      ? buildSpeedTest({ sentAt, firstWordAt, doneAt, engine: answeredBy, model, timings, failed: problem ? 'stopped' : cutOff ? 'cut off' : '', dropped: Boolean(state.lastWindow && state.lastWindow.local && state.lastWindow.dropped) })
      : null;
    // A Lab chat answered by the local model is named after the model on its
    // first reply ("Gemma 4 26B-A4B #2"), as in the portal the Pod came from.
    if (lab && thread && answeredBy === 'local' && model && !thread.labTitled) {
      const firstReply = !(thread.messages || []).some((message) => message && message.role === 'assistant');
      if (firstReply) {
        thread.title = nextLabTitle(prettyModelName(model));
        thread.labTitled = true;
      }
    }
    const extras = {};
    if (speedTest) extras.speedTest = speedTest;
    if (lab) extras.labSetup = labSetupStamp(answeredBy, model, memfrags);
    if (Object.keys(extras).length) keep(extras);
    if (speedTest) addSpeedLine(doc, container, speedTest);

    if (problem) addNote(doc, container, `This reply stopped partway. ${errorText(new PodError(problem))}`);
    else if (cutOff) addNote(doc, container, 'This reply was cut off before it finished. The words above are kept.');
    return text;
  }

  // What the page saves with the reply it just got (speed numbers, the Lab
  // setup), once; {} when there's nothing.
  function replyExtras() {
    const extras = state.pendingExtras || {};
    state.pendingExtras = null;
    // The page saves the reply right after this: then warm up for the next.
    scheduleWarmup();
    return extras;
  }

  // ── Speed tests ──────────────────────────────────────────────────────────

  // The local model's own numbers, from llama.cpp's `timings` (passed on by
  // the stream route): tokens reused from its cache, tokens read fresh, and
  // how long reading and writing took. Other servers send none.
  function localNumbers(timings) {
    if (!timings || typeof timings !== 'object') return null;
    const whole = (value) => (value !== undefined && value !== null && Number.isFinite(Number(value)) ? Math.round(Number(value)) : null);
    const numbers = {
      cached: whole(timings.cache_n),
      uncached: whole(timings.prompt_n),
      readMs: whole(timings.prompt_ms),
      written: whole(timings.predicted_n),
      writeMs: whole(timings.predicted_ms)
    };
    return Object.values(numbers).some((value) => value !== null) ? numbers : null;
  }

  // One reply's numbers, measured from tapping Send.
  function buildSpeedTest({ sentAt, firstWordAt, doneAt, engine, model, timings, failed, dropped }) {
    const local = localNumbers(timings);
    return {
      ...(dropped ? { dropped: true } : {}),
      firstWordMs: firstWordAt ? Math.round(firstWordAt - sentAt) : null,
      totalMs: Math.round(doneAt - sentAt),
      ...(engine ? { engine } : {}),
      ...(model ? { model } : {}),
      ...(local ? { local } : {}),
      ...(failed ? { failed } : {})
    };
  }

  function seconds(ms) {
    return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)} s`;
  }

  function count(value) {
    return Number.isFinite(Number(value)) && value !== null ? Number(value).toLocaleString('en-US') : '—';
  }

  // Writing pace in tokens a second, or null.
  function writingSpeed(local) {
    if (!local || !local.written || !local.writeMs) return null;
    return Math.round((local.written / (local.writeMs / 1000)) * 10) / 10;
  }

  // "gemma-4-26b-a4b-it" → "Gemma 4 26B-A4B"; "ministral-3-14b-instruct-2512"
  // → "Ministral 3 14B".
  function prettyModelName(raw) {
    const base = String(raw || '')
      .split('/')
      .pop()
      .replace(/\.gguf$/i, '')
      .replace(/[:@].*$/, '')
      // A quantization tag ("q4_k_m", "iq3_xs", "f16") isn't part of the name.
      .replace(/[-_.](?:i?q\d|bf16|f16|f32)[a-z0-9_]*$/i, '');
    const words = base
      .split(/[-_\s]+/)
      .filter(Boolean)
      .filter((word) => !/^(?:instruct|it|chat|gguf|q\d.*|\d{4,})$/i.test(word));
    const parts = [];
    words.forEach((word) => {
      if (/^a\d+(?:\.\d+)?b$/i.test(word) && parts.length && /B$/.test(parts[parts.length - 1])) {
        parts[parts.length - 1] += `-${word.toUpperCase()}`;
      } else if (/^\d+(?:\.\d+)?[bm]$/i.test(word)) {
        parts.push(word.toUpperCase());
      } else {
        parts.push(word.charAt(0).toUpperCase() + word.slice(1));
      }
    });
    return parts.join(' ') || 'Local model';
  }

  // Which engine answered: the local model by its own name when reported.
  function engineName(speedTest) {
    if (!speedTest) return '';
    if (speedTest.engine === 'local') return speedTest.model ? prettyModelName(speedTest.model) : 'local model';
    return { openai: 'OpenAI', azure: 'Azure', finetune: 'fine-tune' }[speedTest.engine] || '';
  }

  // "Local model: read 3.7 s (847 new, 3,415 cached) · wrote 6.2 s (167 tokens, 26.9/s)"
  function formatLocalNumbers(local) {
    if (!local) return '';
    const parts = [];
    if (local.readMs !== null || local.uncached !== null) {
      parts.push(`read ${local.readMs !== null ? seconds(local.readMs) : '—'} (${count(local.uncached)} new, ${count(local.cached)} cached)`);
    }
    if (local.writeMs !== null || local.written !== null) {
      const speed = writingSpeed(local);
      parts.push(`wrote ${local.writeMs !== null ? seconds(local.writeMs) : '—'} (${count(local.written)} tokens${speed !== null ? `, ${speed.toFixed(1)}/s` : ''})`);
    }
    return parts.length ? `Local model: ${parts.join(' · ')}` : '';
  }

  // "⏱ First word 1.2 s · done 4.8 s · Gemma 4 26B-A4B"
  function formatSpeedTest(speedTest) {
    if (!speedTest) return '';
    const parts = [speedTest.firstWordMs === null || speedTest.firstWordMs === undefined ? 'No first word' : `First word ${seconds(speedTest.firstWordMs)}`];
    parts.push(speedTest.failed ? `${speedTest.failed} after ${seconds(speedTest.totalMs)}` : `done ${seconds(speedTest.totalMs)}`);
    const name = engineName(speedTest);
    if (name) parts.push(name);
    if (speedTest.dropped) parts.push('↻ older messages dropped');
    const local = formatLocalNumbers(speedTest.local);
    return `⏱ ${parts.join(' · ')}${local ? `\n${local}` : ''}`;
  }

  function speedLine(doc, speedTest) {
    const line = doc.createElement('div');
    line.className = 'escape-pod-speed';
    line.textContent = formatSpeedTest(speedTest);
    return line;
  }

  function addSpeedLine(doc, container, speedTest) {
    container.appendChild(speedLine(doc, speedTest));
  }

  // After the page draws a chat: the speed line under each timed reply.
  function afterRender() {
    // A chat was opened (or drawn again): warm it up if it isn't already.
    scheduleWarmup();
    const doc = root.document;
    const thread = currentThread();
    if (!doc || !thread || !Array.isArray(thread.messages)) return;
    thread.messages.forEach((message, index) => {
      if (!message || message.role !== 'assistant' || !message.speedTest) return;
      const div = doc.querySelector(`#messages [data-message-index="${index}"]`);
      if (div && typeof div.insertAdjacentElement === 'function') div.insertAdjacentElement('afterend', speedLine(doc, message.speedTest));
    });
  }

  // The next free "Name #n" among the Lab's chats.
  function nextLabTitle(name) {
    const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} #(\\d+)$`);
    const all = typeof threads === 'object' && threads ? Object.values(threads) : []; // eslint-disable-line no-undef
    const used = all.filter((thread) => thread && thread.lab).map((thread) => Number((String(thread.title || '').match(pattern) || [])[1] || 0));
    return `${name} #${Math.max(0, ...used) + 1}`;
  }

  // What a Lab reply was made with.
  // `memfrags` is the MemFrags switch when the message was sent (null when
  // MemFrags isn't connected, and then not recorded).
  function labSetupStamp(engine, model, memfrags = null) {
    const window = state.lastWindow || {};
    return {
      engine: engine || '',
      model: model || '',
      promptRevision: labPrompt() ? labPromptRevision() : 0,
      ...(typeof memfrags === 'boolean' ? { memfrags } : {}),
      ...(window.local ? { minUser: window.minUser, windowChunk: window.windowChunk } : { contextWindow: window.size === undefined ? null : window.size }),
      podVersion: VERSION
    };
  }

  function shortText(text, max = 60) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }

  // The chat's speed tests (and, in the Lab, what each reply was made with)
  // as Markdown, for comparing setups.
  function speedTestMarkdown(thread, exportedAt = new Date()) {
    const rows = [];
    let lastUser = '';
    for (const message of (thread && Array.isArray(thread.messages) ? thread.messages : [])) {
      if (message && message.role === 'user') lastUser = typeof message.content === 'string' ? message.content : '';
      if (message && message.role === 'assistant' && (message.speedTest || message.labSetup)) {
        rows.push({ message: shortText(lastUser) || '(no message)', speed: message.speedTest || null, setup: message.labSetup || null });
      }
    }
    const timed = rows.filter((row) => row.speed);
    const withLocal = timed.some((row) => row.speed.local);
    const cell = (ms) => (ms === null || ms === undefined ? '—' : (Math.max(0, Number(ms) || 0) / 1000).toFixed(1));
    const lines = [
      `# Speed test: ${(thread && thread.title) || 'New conversation'}`,
      '',
      `${thread && thread.lab ? 'Lab chat' : 'Chat'} · exported ${exportedAt.toLocaleString('en-US')} · GPT-4o Escape Pod ${VERSION}`,
      ''
    ];
    if (!timed.length) {
      lines.push('No timed replies in this chat yet.');
    } else {
      lines.push(
        `| # | Message | Engine | First word (s) | Done (s) |${withLocal ? ' Reading (s) | Writing (s) | Tokens written | Writing speed (tokens/s) | Cached tokens | Uncached tokens |' : ''}`,
        `| --- | --- | --- | --- | --- |${withLocal ? ' --- | --- | --- | --- | --- | --- |' : ''}`
      );
      timed.forEach((row, index) => {
        const s = row.speed;
        const local = s.local;
        const localCells = local
          ? [cell(local.readMs), cell(local.writeMs), count(local.written), writingSpeed(local) === null ? '—' : writingSpeed(local).toFixed(1), count(local.cached), count(local.uncached)]
          : ['—', '—', '—', '—', '—', '—'];
        lines.push(
          `| ${index + 1} | ${row.message.replace(/\|/g, '\\|')} | ${engineName(s) || '—'} | ${cell(s.firstWordMs)} | ${s.failed ? `${cell(s.totalMs)} (${s.failed})` : cell(s.totalMs)} |${withLocal ? ` ${localCells.join(' | ')} |` : ''}`
        );
      });
      const done = timed.filter((row) => !row.speed.failed);
      const avg = (key) => (done.length ? done.reduce((sum, row) => sum + (Number(row.speed[key]) || 0), 0) / done.length : 0);
      const unfinished = timed.length - done.length;
      lines.push('', `Average: first word ${cell(avg('firstWordMs'))} s, done ${cell(avg('totalMs'))} s (${done.length} ${done.length === 1 ? 'reply' : 'replies'}${unfinished ? `; ${unfinished} without a full reply, not counted` : ''}).`);
    }
    const setups = rows.filter((row) => row.setup);
    if (setups.length) {
      lines.push('', '## Lab setup', '');
      const seen = new Set();
      setups.forEach((row, index) => {
        const setup = row.setup;
        const window = setup.minUser
          ? `chunked trimming: at least ${setup.minUser} of your messages, dropping ${setup.windowChunk} at a time`
          : setup.contextWindow === 0
            ? 'context window: all messages'
            : setup.contextWindow
              ? `context window: ${setup.contextWindow} messages`
              : 'context window: —';
        const memfrags = typeof setup.memfrags === 'boolean' ? `, MemFrags ${setup.memfrags ? 'on' : 'off'}` : '';
        const text = `engine ${setup.engine || '—'}${setup.model ? ` (${setup.model})` : ''}, ${setup.promptRevision ? `Lab prompt revision ${setup.promptRevision}` : 'main prompt'}, ${window}${memfrags}`;
        if (seen.has(text)) return;
        seen.add(text);
        lines.push(`- From reply ${index + 1}: ${text}`);
      });
    }
    return `${lines.join('\n')}\n`;
  }

  function downloadText(doc, filename, text) {
    const blob = new Blob([text], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    // Keeps Ellivien's page from treating the click as one outside the menu.
    link.addEventListener('click', (event) => event.stopPropagation());
    doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportSpeedTests() {
    const doc = root.document;
    const thread = currentThread();
    if (!doc || !thread) return;
    const name = String(thread.title || 'chat')
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    downloadText(doc, `Speed test - ${name || 'chat'}.md`, speedTestMarkdown(thread));
  }

  // ── Going to the Lab and back ────────────────────────────────────────────

  // Opens the newest chat on the other side, or starts one there.
  function toggleLab(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
      event.stopPropagation();
    }
    const goingToLab = !inLab();
    const all = typeof threads === 'object' && threads ? Object.values(threads) : []; // eslint-disable-line no-undef
    const newest = all
      .filter((thread) => Boolean(thread && thread.lab) === goingToLab)
      .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0))[0];
    state.openingSide = goingToLab ? 'lab' : 'main';
    try {
      if (newest && typeof root.switchThread === 'function') root.switchThread(newest.id);
      else if (typeof root.createNewThread === 'function') root.createNewThread();
    } finally {
      state.openingSide = '';
    }
    if (typeof root.renderThreadList === 'function') root.renderThreadList();
    render();
    refreshFinetune();
    return false;
  }

  // ── Check the local model ────────────────────────────────────────────────

  async function checkLocalModel() {
    if (state.checking) return;
    state.checking = true;
    state.check = null;
    render();
    try {
      state.check = await requestJson(ROUTES.localCheck);
    } catch (error) {
      state.check = { ok: false, steps: [{ name: 'Check', state: 'fail', detail: errorText(error) }] };
    }
    state.checking = false;
    render();
  }

  // ── Talking to the Pod's settings routes ─────────────────────────────────

  async function requestJson(url, init) {
    const options = Object.assign({ cache: 'no-store' }, init || {});
    options.headers = authHeaders(options.body ? { 'Content-Type': 'application/json' } : {});
    const response = await root.fetch(url, options);
    const data = await readJson(response);
    if (!response.ok) throw new PodError(Object.assign({ status: response.status }, data));
    return data;
  }

  // The Password + KV page shows its password screen until you sign in.
  function passwordScreenShowing() {
    const doc = root.document;
    const gate = doc && typeof doc.getElementById === 'function' ? doc.getElementById('auth-gate') : null;
    return Boolean(gate && gate.style && gate.style.display && gate.style.display !== 'none');
  }

  async function refreshEngine(options) {
    const quiet = Boolean(options && options.quiet);
    clearTimeout(state.signInTimer);
    try {
      state.engineStatus = await requestJson(ROUTES.engine);
      state.engineCheckedAt = Date.now();
      state.engineProblem = '';
      if (state.engineStatus.engine) storageSet(ENGINE_CACHE_KEY, state.engineStatus.engine);
    } catch (error) {
      if (error.info && error.info.status === 401 && passwordScreenShowing()) {
        // Not signed in yet: check again once the password is in.
        state.engineProblem = '';
        state.signInTimer = setTimeout(() => refreshEngine(), 2 * SECOND);
        render();
        return;
      }
      state.engineProblem = errorText(error);
    }
    render();
    if (!quiet) refreshFinetune();
  }

  async function chooseEngine(engine) {
    if (!state.engineStatus || state.engineSaving || engine === currentEngine()) return;
    state.engineSaving = engine;
    state.engineProblem = '';
    render();
    try {
      state.engineStatus = await requestJson(ROUTES.engine, { method: 'POST', body: JSON.stringify({ engine }) });
      state.engineCheckedAt = Date.now();
      storageSet(ENGINE_CACHE_KEY, state.engineStatus.engine);
      if (root.dispatchEvent && typeof root.CustomEvent === 'function') {
        root.dispatchEvent(new root.CustomEvent('escape-pod-engine-changed', { detail: { engine: state.engineStatus.engine } }));
      }
    } catch (error) {
      state.engineProblem = `Nothing changed. ${errorText(error)}`;
    }
    state.engineSaving = '';
    render();
    refreshFinetune();
  }

  function schedule(ms) {
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(refreshFinetune, ms);
  }

  async function refreshFinetune() {
    clearTimeout(state.pollTimer);
    if (chatEngine() !== 'finetune') {
      state.finetune = null;
      render();
      return;
    }
    try {
      // "visible" tells the server the portal is on screen, so the optional
      // ready notification isn't sent while you're watching.
      const visible = root.document && root.document.visibilityState === 'visible' ? '?visible=1' : '';
      state.finetune = await requestJson(`${ROUTES.finetune}${visible}`);
      render();
      schedule(state.finetune.state === 'waking' ? 15 * SECOND : MINUTE);
    } catch (error) {
      console.warn('[escape-pod] fine-tune status unavailable:', error.message);
      schedule(MINUTE);
    }
  }

  async function finetuneAction(action) {
    if (state.finetuneBusy) return;
    state.finetuneBusy = true;
    state.finetuneProblem = '';
    render();
    try {
      state.finetune = await requestJson(ROUTES.finetune, { method: 'POST', body: JSON.stringify({ action }) });
    } catch (error) {
      state.finetuneProblem = errorText(error);
    }
    state.finetuneBusy = false;
    render();
    schedule(15 * SECOND);
  }

  // ── What the controls say ────────────────────────────────────────────────

  // Which engines aren't set up, and what each is missing.
  function missingLines(status) {
    if (!status || !status.engines) return [];
    return ENGINES.filter((engine) => status.engines[engine.id] && !status.engines[engine.id].configured).map((engine) => {
      const info = status.engines[engine.id];
      const missing = Array.isArray(info.missing) && info.missing.length ? info.missing.join(', ') : '';
      if (engine.id === 'local' && info.enabled === false) return `${engine.label}: turned off (LOCAL_MODEL_ENABLED)`;
      return `${engine.label}: not set up yet${missing ? ` (missing ${missing})` : ''}`;
    });
  }

  // The engine buttons. In the Lab they choose the Lab's own engine (saved
  // on this device); elsewhere, the portal's (saved for every device).
  function engineView(options) {
    const lab = Boolean(options && options.lab);
    const status = state.engineStatus;
    const chosen = lab ? (status && status.canSwitch ? labSettings().engine : currentEngine()) : currentEngine();
    const buttons = ENGINES.map((engine) => {
      const info = status && status.engines ? status.engines[engine.id] : null;
      const ready = Boolean(info && info.configured);
      return {
        id: engine.id,
        label: engine.label,
        selected: engine.id === chosen,
        saving: !lab && engine.id === state.engineSaving,
        disabled: !status || !status.canSwitch || !ready || (!lab && Boolean(state.engineSaving)),
        title: ready ? '' : 'Not set up on this portal yet'
      };
    });
    let note = '';
    if (state.engineProblem) note = state.engineProblem;
    else if (!status) note = 'Checking which engines are set up…';
    else if (!lab && state.engineSaving) note = 'Saving…';
    else if (!lab && status.warning) note = status.warning;
    else if (!status.canSwitch) {
      note = lab
        ? "The Lab uses the portal's engine here. Its own engine choice needs the Password + KV version of the portal."
        : 'Set by ESCAPE_POD_ENGINE. Switching here needs the Password + KV version of the portal.';
    } else note = lab ? "The Lab's choice, saved on this device. Your main chats keep theirs." : 'Your choice is saved for every device.';
    return { buttons, note, problem: Boolean(state.engineProblem), missing: status ? missingLines(status) : [] };
  }

  function speedView() {
    const on = speedTestOn();
    return {
      buttons: [
        { id: 'off', label: 'Off', selected: !on, disabled: false },
        { id: 'on', label: 'On', selected: on, disabled: false }
      ],
      note: on ? 'Each reply shows how long it took, saved with the reply.' : ''
    };
  }

  // The Lab's MemFrags switch, as data. Shown only when MemFrags is connected.
  function memfragsView() {
    const on = memfragsOn();
    return {
      shown: memfragsConnected(),
      buttons: [
        { id: 'off', label: 'Off', selected: !on, disabled: false },
        { id: 'on', label: 'On', selected: on, disabled: false }
      ],
      note: on ? '' : 'Lab replies are sent without MemFrags. Your main chats still use them.'
    };
  }

  // The chunked-trimming choice, as data.
  function windowView() {
    const choice = localWindow();
    return {
      sizes: { buttons: WINDOW_SIZES.map((n) => ({ id: n, label: String(n), selected: n === choice.minUser, disabled: false })) },
      chunks: { buttons: WINDOW_CHUNKS.map((n) => ({ id: n, label: String(n), selected: n === choice.windowChunk, disabled: false })) },
      shown: chatEngine() === 'local'
    };
  }

  // The Lab's own settings, as data.
  function labView() {
    const prompt = labPrompt();
    return {
      promptNote: prompt ? `Lab prompt, revision ${labPromptRevision()}.` : 'Using your main companion prompt until you write a Lab prompt.',
      checking: state.checking,
      check: state.check
    };
  }

  function styleView() {
    const lock = state.styleLock || (speedTestOn() ? { style: 'as-written', reason: SPEED_LOCK_REASON } : null);
    return {
      buttons: STYLES.map((style) => ({
        id: style.id,
        label: style.label,
        selected: style.id === replyStyle(),
        disabled: Boolean(lock) && style.id !== lock.style
      })),
      note: lock ? lock.reason : ''
    };
  }

  // The fine-tune pill, as data (rendered by renderPill).
  function pillView(status, extra) {
    const busy = Boolean(extra && extra.busy);
    const problem = (extra && extra.problem) || '';
    if (!status || status.configured !== true) return { hidden: true };
    if (status.state === 'asleep') {
      return status.canWake
        ? { hidden: false, icon: true, text: 'The fine-tune is asleep', button: { action: 'wake', label: busy ? 'Waking…' : `Wake (${minutesText(status.minutesAvailable)})` }, busy, problem }
        : { hidden: false, icon: true, text: 'The fine-tune is asleep · no minutes left today', button: null, busy, problem };
    }
    if (status.state === 'waking') {
      return { hidden: false, text: 'Waking the fine-tune… this takes a few minutes', button: null, busy, problem };
    }
    return {
      hidden: false,
      warn: Boolean(status.warn),
      text: status.warn
        ? `The fine-tune is awake · only ${minutesText(status.minutesLeft)} left`
        : `The fine-tune is awake · ${minutesText(status.minutesLeft)} left`,
      button: { action: 'sleep', label: busy ? 'Sleeping…' : 'Sleep' },
      busy,
      problem
    };
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  const CSS = `
.sidebar-settings > .escape-pod-setting { margin: 10px 0 0; padding: 14px; border: 1px solid var(--border); border-left: 4px solid var(--secondary); border-radius: 8px; background: var(--bg-main); box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
.escape-pod-pane[hidden] { display: none; }
.escape-pod-heading { font-size: 13px; color: var(--text-main); font-weight: 600; margin: 0 0 8px; line-height: 1.5; }
.escape-pod-pane > .escape-pod-heading:not(:first-child), .escape-pod-pane > div > .escape-pod-heading:first-child { margin-top: 16px; }
.escape-pod-options { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.escape-pod-options.four { grid-template-columns: repeat(4, 1fr); }
.escape-pod-options.three { grid-template-columns: repeat(3, 1fr); }
.escape-pod-label { font-size: 12px; color: var(--text-main); margin: 8px 0 6px; line-height: 1.4; }
.escape-pod-window[hidden] { display: none; }
.escape-pod-option, .escape-pod-action { font: inherit; font-size: 13px; padding: 8px 6px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-chat); color: var(--text-main); cursor: pointer; touch-action: manipulation; }
.escape-pod-action { width: 100%; margin-top: 6px; }
.escape-pod-option[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: #fff; font-weight: 600; }
.escape-pod-engines .escape-pod-option { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.escape-pod-option:disabled, .escape-pod-action:disabled { opacity: 0.5; cursor: default; }
.escape-pod-option[aria-pressed="true"]:disabled { opacity: 1; }
.escape-pod-status { font-size: 12px; color: var(--text-dim); line-height: 1.45; margin: 8px 0 0; }
.escape-pod-status.problem { color: #dc2626; }
.escape-pod-status:empty { display: none; }
.escape-pod-missing { list-style: none; margin: 6px 0 0; padding: 0; font-size: 12px; color: var(--text-dim); line-height: 1.45; }
.escape-pod-missing:empty { display: none; }
.escape-pod-check { list-style: none; margin: 8px 0 0; padding: 0; font-size: 12px; line-height: 1.45; color: var(--text-main); }
.escape-pod-check li { display: flex; gap: 6px; margin-top: 4px; }
.escape-pod-check .mark { flex: 0 0 auto; width: 1em; text-align: center; font-weight: 700; }
.escape-pod-check .ok .mark { color: var(--primary); }
.escape-pod-check .fail .mark { color: #dc2626; }
.escape-pod-check .wait .mark, .escape-pod-check .unknown .mark { color: var(--text-dim); }
.sidebar-action-btn.escape-pod-lab-btn { background: var(--secondary); }
.escape-pod-lab-badge { margin-left: 8px; padding: 2px 8px; border-radius: 999px; background: var(--secondary); color: #fff; font-size: 12px; font-weight: 600; vertical-align: middle; }
.escape-pod-lab-badge[hidden] { display: none; }
.escape-pod-pill { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; width: fit-content; max-width: calc(100% - 48px); margin: 8px auto; padding: 6px 8px 6px 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-chat); color: var(--text-main); font-size: 13px; }
.escape-pod-pill[hidden] { display: none; }
.escape-pod-pill.warn { border-color: var(--secondary); box-shadow: 0 0 0 1px var(--secondary); }
.escape-pod-pill-icon { width: 16px; height: 16px; margin-right: -2px; fill: currentColor; color: var(--text-dim); }
.escape-pod-pill-btn { border: 1px solid var(--border); border-radius: 999px; background: var(--bg-main); color: var(--text-main); font: inherit; font-size: 12px; font-weight: 600; padding: 3px 10px; cursor: pointer; touch-action: manipulation; }
.escape-pod-pill-btn:disabled { opacity: 0.6; cursor: default; }
.escape-pod-pill-error { flex-basis: 100%; text-align: center; font-size: 12px; color: #dc2626; }
.escape-pod-note { align-self: flex-start; max-width: 80%; margin: -4px 0 12px; font-size: 12px; color: var(--text-dim); font-style: italic; }
.escape-pod-speed { align-self: flex-start; max-width: 80%; margin: -4px 0 12px; font-size: 11px; color: var(--text-dim); white-space: pre-line; font-variant-numeric: tabular-nums; }
`;

  const CHECK_MARKS = { ok: '✓', fail: '✕', wait: '…', unknown: '–' };

  let settingEl = null;
  let pillEl = null;
  let labButton = null;
  let labBadge = null;

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function part(name) {
    return settingEl ? settingEl.querySelector(`[data-escape-pod="${name}"]`) : null;
  }

  // Buttons are made once and then updated in place. (Ellivien's page closes
  // the menu when a click lands outside it, and a button replaced mid-click
  // no longer counts as inside.)
  function renderOptions(doc, container, view, onPick) {
    if (!container) return;
    if (!container.escapePodButtons) container.escapePodButtons = new Map();
    const made = container.escapePodButtons;
    for (const button of view.buttons) {
      let node = made.get(button.id);
      if (!node) {
        node = el(doc, 'button', 'escape-pod-option');
        node.type = 'button';
        node.addEventListener('click', () => onPick(button.id));
        made.set(button.id, node);
        container.appendChild(node);
      }
      node.textContent = button.saving ? `${button.label}…` : button.label;
      node.setAttribute('aria-pressed', String(button.selected));
      node.disabled = button.disabled;
      node.title = button.title || '';
    }
  }

  function setText(name, text, problem) {
    const node = part(name);
    if (!node) return;
    node.textContent = text || '';
    if (problem !== undefined) node.classList.toggle('problem', Boolean(problem));
  }

  function setList(name, lines) {
    const node = part(name);
    if (!node) return;
    node.textContent = '';
    for (const line of lines) node.appendChild(el(node.ownerDocument, 'li', '', line));
  }

  function renderSetting() {
    if (!settingEl) return;
    const doc = settingEl.ownerDocument;
    const lab = inLab();
    part('main').hidden = lab;
    part('lab').hidden = !lab;

    const pickSpeed = (id) => setSpeedTest(id === 'on');
    const pickMemfrags = (id) => setMemfrags(id === 'on');
    // While the local model answers, chunked trimming replaces Ellivien's
    // Context window (her saved number is kept, and comes back with any
    // other engine).
    const windows = windowView();
    const herWindow = doc.querySelector('.sidebar-settings > .context-window-setting');
    if (herWindow) herWindow.style.display = windows.shown ? 'none' : '';
    const prefix = lab ? 'lab' : 'main';
    part(`${prefix}-window`).hidden = !windows.shown;
    renderOptions(doc, part(`${prefix}-sizes`), windows.sizes, (n) => saveLocalWindow({ minUser: n }));
    renderOptions(doc, part(`${prefix}-chunks`), windows.chunks, (n) => saveLocalWindow({ windowChunk: n }));
    if (lab) part('lab-window-other').hidden = windows.shown;
    if (!lab) {
      const engines = engineView();
      renderOptions(doc, part('engines'), engines, chooseEngine);
      setText('engine-note', engines.note, engines.problem);
      setList('missing', engines.missing);
      const styles = styleView();
      renderOptions(doc, part('styles'), styles, setReplyStyle);
      setText('style-note', styles.note);
      return;
    }

    const engines = engineView({ lab: true });
    renderOptions(doc, part('lab-engines'), engines, (id) => saveLabSettings({ engine: id }));
    setText('lab-engine-note', engines.note, engines.problem);
    setList('lab-missing', engines.missing);
    const labStyles = styleView();
    renderOptions(doc, part('lab-styles'), labStyles, setReplyStyle);
    setText('lab-style-note', labStyles.note);
    const speed = speedView();
    renderOptions(doc, part('lab-speed'), speed, pickSpeed);
    setText('lab-speed-note', speed.note);
    const memfragsSwitch = memfragsView();
    part('lab-memfrags').hidden = !memfragsSwitch.shown;
    renderOptions(doc, part('lab-memfrags-options'), memfragsSwitch, pickMemfrags);
    setText('lab-memfrags-note', memfragsSwitch.note);
    const view = labView();
    setText('lab-prompt-note', view.promptNote);
    const checkButton = part('lab-check');
    checkButton.disabled = view.checking;
    checkButton.textContent = view.checking ? 'Checking…' : 'Check the local model';
    const results = part('lab-check-results');
    results.textContent = '';
    for (const step of (view.check && view.check.steps) || []) {
      const row = el(doc, 'li', String(step.state || 'unknown'));
      row.appendChild(el(doc, 'span', 'mark', CHECK_MARKS[step.state] || '–'));
      const text = el(doc, 'span');
      text.appendChild(el(doc, 'strong', '', `${step.name}: `));
      text.appendChild(doc.createTextNode(String(step.detail || '')));
      row.appendChild(text);
      results.appendChild(row);
    }
  }

  function renderLabButton() {
    if (labButton) labButton.textContent = inLab() ? 'Back to main chats' : 'Go to the Lab';
    if (labBadge) labBadge.hidden = !inLab();
  }

  function sleepIcon(doc) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'escape-pod-pill-icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z');
    svg.appendChild(path);
    return svg;
  }

  function renderPill() {
    if (!pillEl) return;
    const doc = pillEl.ownerDocument;
    const view = pillView(state.finetune, { busy: state.finetuneBusy, problem: state.finetuneProblem });
    pillEl.hidden = view.hidden;
    if (view.hidden) return;
    pillEl.className = `escape-pod-pill${view.warn ? ' warn' : ''}`;
    pillEl.textContent = '';
    if (view.icon) pillEl.appendChild(sleepIcon(doc));
    pillEl.appendChild(el(doc, 'span', 'escape-pod-pill-text', view.text));
    if (view.button) {
      const button = el(doc, 'button', 'escape-pod-pill-btn', view.button.label);
      button.type = 'button';
      button.disabled = view.busy;
      button.addEventListener('click', () => finetuneAction(view.button.action));
      pillEl.appendChild(button);
    }
    if (view.problem) pillEl.appendChild(el(doc, 'span', 'escape-pod-pill-error', view.problem));
  }

  function render() {
    renderSetting();
    renderLabButton();
    renderPill();
    // A changed engine, window or prompt may need a fresh warm-up.
    scheduleWarmup();
  }

  function mainPrompt() {
    return typeof root.getCompanionSystemPrompt === 'function' ? String(root.getCompanionSystemPrompt() || '') : '';
  }

  // The Lab prompt editor, in the same style as Ellivien's prompt editor.
  // It starts as a copy of the main prompt; "Reset to main prompt" copies
  // it in again (a second tap confirms), saved as a new revision.
  function showLabPromptEditor() {
    const doc = root.document;
    if (!doc) return;
    const overlay = el(doc, 'div', 'modal-overlay active');
    overlay.style.cssText = 'align-items:flex-start;overflow-y:auto;padding:max(16px,env(safe-area-inset-top)) 12px max(16px,env(safe-area-inset-bottom))';
    const modal = el(doc, 'div', 'modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.style.cssText = 'box-sizing:border-box;width:min(100%,680px);max-width:680px;margin:0 auto;padding:20px';
    const title = el(doc, 'h3', '', 'Lab prompt');
    title.style.cssText = 'margin:0 0 10px';
    const intro = el(
      doc,
      'p',
      '',
      'Used for chats in the Lab instead of your companion prompt, so you can try changes without touching your main chats. It starts as a copy of your companion prompt. Saved in this browser; each save gets a new revision number, recorded with every Lab reply.'
    );
    intro.style.cssText = 'margin:0 0 12px;font-size:14px;line-height:1.45';
    const textarea = el(doc, 'textarea');
    textarea.setAttribute('aria-label', 'Lab prompt');
    textarea.placeholder = 'Write or paste the Lab prompt here…';
    textarea.style.cssText = 'box-sizing:border-box;width:100%;min-height:min(48vh,420px);max-height:60vh;resize:vertical;padding:12px;border:1px solid var(--border);border-radius:8px;background:var(--bg-main);color:var(--text-main);font:inherit;line-height:1.45';
    textarea.value = labPrompt() || mainPrompt();
    const status = el(doc, 'p', '', labPrompt() ? `Lab prompt, revision ${labPromptRevision()}.` : 'A copy of your companion prompt. Not saved as a Lab prompt yet.');
    status.setAttribute('aria-live', 'polite');
    status.style.cssText = 'margin:8px 0 0;font-size:13px;color:var(--text-dim)';
    const row = el(doc, 'div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-top:14px';
    const save = el(doc, 'button', 'sidebar-action-btn', 'Save Lab prompt');
    save.type = 'button';
    save.style.cssText = 'margin:0;flex:1 1 150px';
    const RESET_LABEL = 'Reset to main prompt';
    const reset = el(doc, 'button', 'sidebar-action-btn secondary', RESET_LABEL);
    reset.type = 'button';
    reset.style.cssText = 'margin:0;flex:1 1 150px';
    const cancel = el(doc, 'button', 'sidebar-action-btn secondary', 'Cancel');
    cancel.type = 'button';
    cancel.style.cssText = 'margin:0;flex:1 1 110px';
    row.append(save, reset, cancel);
    modal.append(title, intro, textarea, status, row);
    let resetArmed = false;
    let resetTimer = null;
    reset.addEventListener('click', () => {
      if (!resetArmed) {
        resetArmed = true;
        reset.textContent = 'Confirm reset';
        resetTimer = setTimeout(() => {
          resetArmed = false;
          reset.textContent = RESET_LABEL;
        }, 4000);
        return;
      }
      clearTimeout(resetTimer);
      resetArmed = false;
      reset.textContent = RESET_LABEL;
      const main = mainPrompt();
      textarea.value = main;
      const revision = saveLabPrompt(main);
      status.textContent = main ? `Reset to your companion prompt · revision ${revision}.` : 'Your companion prompt is empty, so there was nothing to copy.';
    });
    overlay.appendChild(modal);
    doc.body.appendChild(overlay);
    textarea.focus();
    save.addEventListener('click', () => {
      saveLabPrompt(textarea.value);
      overlay.remove();
    });
    cancel.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (event) => {
      // Ellivien's page closes the menu on a click outside it; the editor
      // was opened from the menu, so it stays open behind it.
      event.stopPropagation();
      if (event.target === overlay) overlay.remove();
    });
    overlay.addEventListener('touchend', (event) => event.stopPropagation(), { passive: true });
  }

  function buildOptions(doc, name, label, extraClass) {
    const node = el(doc, 'div', `escape-pod-options${extraClass ? ` ${extraClass}` : ''}`);
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', label);
    node.dataset.escapePod = name;
    return node;
  }

  function buildPart(doc, tag, className, name, text) {
    const node = el(doc, tag, className, text);
    node.dataset.escapePod = name;
    return node;
  }

  function buildWindow(doc, prefix) {
    const section = buildPart(doc, 'div', 'escape-pod-window', `${prefix}-window`);
    section.hidden = true;
    section.append(
      el(doc, 'p', 'escape-pod-heading', 'Chat window (local model)'),
      el(doc, 'p', 'escape-pod-label', 'At least this many of your messages stay'),
      buildOptions(doc, `${prefix}-sizes`, 'At least this many of your messages stay', 'four'),
      el(doc, 'p', 'escape-pod-label', 'Older messages drop off this many at a time'),
      buildOptions(doc, `${prefix}-chunks`, 'Older messages drop off this many at a time', 'three'),
      el(
        doc,
        'p',
        'escape-pod-status',
        'The start of the chat stays the same between drops, so the local model reuses what it already read. Takes the place of Context window while the local model answers.'
      )
    );
    return section;
  }

  function buildSetting(doc) {
    const setting = el(doc, 'div', 'escape-pod-setting');

    const main = buildPart(doc, 'div', 'escape-pod-pane', 'main');
    main.append(
      el(doc, 'p', 'escape-pod-heading', 'Engine'),
      buildOptions(doc, 'engines', 'Engine', 'escape-pod-engines'),
      buildPart(doc, 'p', 'escape-pod-status', 'engine-note'),
      buildPart(doc, 'ul', 'escape-pod-missing', 'missing'),
      el(doc, 'p', 'escape-pod-heading', 'Replies'),
      buildOptions(doc, 'styles', 'Replies'),
      buildPart(doc, 'p', 'escape-pod-status', 'style-note'),
      buildWindow(doc, 'main')
    );

    const lab = buildPart(doc, 'div', 'escape-pod-pane', 'lab');
    lab.hidden = true;
    const promptButton = el(doc, 'button', 'escape-pod-action', 'Edit the Lab prompt');
    promptButton.type = 'button';
    promptButton.addEventListener('click', showLabPromptEditor);
    const checkButton = buildPart(doc, 'button', 'escape-pod-action', 'lab-check', 'Check the local model');
    checkButton.type = 'button';
    checkButton.addEventListener('click', checkLocalModel);
    const results = buildPart(doc, 'ul', 'escape-pod-check', 'lab-check-results');
    results.setAttribute('aria-live', 'polite');
    const labExport = el(doc, 'button', 'escape-pod-action', "Export this chat's speed tests");
    labExport.type = 'button';
    labExport.addEventListener('click', exportSpeedTests);
    // Only for portals with Ellivien MemFrags connected (named as she names it).
    const memfragsBlock = buildPart(doc, 'div', '', 'lab-memfrags');
    memfragsBlock.hidden = true;
    memfragsBlock.append(
      el(doc, 'p', 'escape-pod-heading', 'MemFrags'),
      buildOptions(doc, 'lab-memfrags-options', 'MemFrags'),
      buildPart(doc, 'p', 'escape-pod-status', 'lab-memfrags-note')
    );
    const windowOther = buildPart(doc, 'div', '', 'lab-window-other');
    windowOther.append(
      el(doc, 'p', 'escape-pod-heading', 'Chat window'),
      el(doc, 'p', 'escape-pod-status', "With this engine, the Lab uses the Context window setting below, like your main chats.")
    );
    lab.append(
      el(doc, 'p', 'escape-pod-heading', 'Lab engine'),
      buildOptions(doc, 'lab-engines', 'Lab engine', 'escape-pod-engines'),
      buildPart(doc, 'p', 'escape-pod-status', 'lab-engine-note'),
      buildPart(doc, 'ul', 'escape-pod-missing', 'lab-missing'),
      el(doc, 'p', 'escape-pod-heading', 'Replies'),
      buildOptions(doc, 'lab-styles', 'Replies'),
      buildPart(doc, 'p', 'escape-pod-status', 'lab-style-note'),
      memfragsBlock,
      el(doc, 'p', 'escape-pod-heading', 'Speed test mode'),
      buildOptions(doc, 'lab-speed', 'Speed test mode'),
      buildPart(doc, 'p', 'escape-pod-status', 'lab-speed-note'),
      labExport,
      buildWindow(doc, 'lab'),
      windowOther,
      el(doc, 'p', 'escape-pod-heading', 'Lab prompt'),
      buildPart(doc, 'p', 'escape-pod-status', 'lab-prompt-note'),
      promptButton,
      el(doc, 'p', 'escape-pod-heading', 'Local model'),
      checkButton,
      results
    );
    setting.append(main, lab);
    return setting;
  }

  function mount(doc) {
    if (!doc.getElementById('escape-pod-style')) {
      const style = el(doc, 'style');
      style.id = 'escape-pod-style';
      style.textContent = CSS;
      doc.head.appendChild(style);
    }
    const details = doc.querySelector('.sidebar-settings');
    if (details && !settingEl) {
      settingEl = buildSetting(doc);
      const summary = details.querySelector('summary');
      details.insertBefore(settingEl, summary ? summary.nextSibling : details.firstChild);
      // Opening the settings shows the latest choice (another device may
      // have changed it).
      details.addEventListener('toggle', () => {
        if (details.open) refreshEngine();
      });
    }
    // "Go to the Lab", with Ellivien's sidebar buttons, above the search.
    const search = doc.getElementById('thread-search');
    if (search && !labButton) {
      labButton = el(doc, 'button', 'sidebar-action-btn escape-pod-lab-btn', 'Go to the Lab');
      labButton.type = 'button';
      labButton.addEventListener('click', toggleLab);
      search.parentNode.insertBefore(labButton, search);
    }
    const title = doc.getElementById('title');
    if (title && !labBadge) {
      labBadge = el(doc, 'span', 'escape-pod-lab-badge', 'Lab');
      labBadge.hidden = true;
      title.insertAdjacentElement('afterend', labBadge);
    }
    const input = doc.getElementById('input-container');
    if (input && !pillEl) {
      pillEl = el(doc, 'div', 'escape-pod-pill');
      pillEl.id = 'escape-pod-pill';
      pillEl.setAttribute('aria-live', 'polite');
      pillEl.hidden = true;
      input.parentNode.insertBefore(pillEl, input);
    }
    const box = doc.getElementById('input');
    if (box && !box.dataset.escapePodWake) {
      box.dataset.escapePodWake = '1';
      box.addEventListener('input', () => {
        if (String(box.value || '').trim()) wakeChatFunction();
      });
    }
    render();
    refreshEngine();
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'visible') refreshEngine();
    });
  }

  root.EscapePod = Object.freeze({
    VERSION,
    getReply,
    errorText,
    currentEngine,
    replyStyle,
    setReplyStyle,
    lockReplyStyle,
    unlockReplyStyle,
    refresh: () => refreshEngine(),
    // Called by index.html for the Lab and speed tests.
    systemPrompt,
    liveMessages,
    replyExtras,
    showsThread,
    tagNewThread,
    afterRender,
    // The Lab.
    inLab: () => inLab(),
    toggleLab,
    // For tests.
    _internals: Object.freeze({
      PodError,
      createEventReader,
      chooseRoute,
      pillView,
      engineView,
      styleView,
      speedView,
      labView,
      labSettings,
      saveLabSettings,
      localWindow,
      saveLocalWindow,
      chunkedMessages,
      windowView,
      saveLabPrompt,
      setSpeedTest,
      memfragsView,
      setMemfrags,
      warmupMessages,
      runWarmup,
      wakeChatFunction,
      labSetupStamp,
      formatSpeedTest,
      speedTestMarkdown,
      prettyModelName,
      state,
      ROUTES
    })
  });

  const doc = root.document;
  if (doc && typeof doc.getElementById === 'function') {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => mount(doc), { once: true });
    else mount(doc);
  }
})(typeof window !== 'undefined' ? window : globalThis);
