/*
   GPT-4o Escape Pod — the browser side.

   Copy this file next to the portal's index.html. It adds, on its own:
     - an "Engine" block at the top of the sidebar's "Display & context"
       settings: which engine answers (OpenAI, Azure, Fine-tune, Local model)
       and how replies appear (All at once, or As it's written);
     - the fine-tune pill above the message box (asleep, waking, awake, with
       Wake and Sleep), when the fine-tune is chosen and its switch is set up;
     - EscapePod.getReply(), which sendMessage() calls to get each reply, and
       EscapePod.errorText(), which turns a failure into a plain message.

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

  const ROUTES = Object.freeze({
    stream: '/.netlify/functions/escape-pod-stream',
    engine: '/.netlify/functions/escape-pod-engine',
    finetune: '/.netlify/functions/escape-pod-finetune',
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
    signInTimer: null
  };

  function currentEngine() {
    if (state.engineStatus && state.engineStatus.engine) return state.engineStatus.engine;
    return storageGet(ENGINE_CACHE_KEY) || '';
  }

  function replyStyle() {
    return state.styleLock ? state.styleLock.style : state.replyStyle;
  }

  function setReplyStyle(style) {
    if (!STYLES.some((s) => s.id === style)) return replyStyle();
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
     them); typing (the typing dots); container (#messages); render (the
     page's renderMessageMarkup). Throws a PodError when no words arrived;
     words that did arrive are kept, with a note saying what happened.
  */
  async function getReply(options) {
    const opts = options || {};
    const doc = opts.document || root.document;
    const fetcher = opts.fetch || root.fetch.bind(root);
    const render = opts.render || ((text) => String(text));
    const container = opts.container;
    const style = replyStyle();
    // Only Ellivien's OpenAI route depends on the engine being known here.
    // Another device may have switched it, so an old reading is checked
    // again first. If it can't be read, the stream route decides.
    if (style === 'all-at-once' && Date.now() - state.engineCheckedAt > ENGINE_FRESH_MS) {
      await refreshEngine({ quiet: true });
    }
    const engine = state.engineProblem || !state.engineStatus ? '' : state.engineStatus.engine;
    const body = JSON.stringify({
      messages: opts.messages,
      reasoningEffort: opts.reasoningEffort,
      verbosity: opts.verbosity
    });
    const removeTyping = () => {
      if (opts.typing && typeof opts.typing.remove === 'function') opts.typing.remove();
    };

    if (chooseRoute(engine, style) === 'openai') {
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

    const answeredBy = response.headers.get('x-escape-pod-engine') || engine;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events = createEventReader();
    let text = '';
    let bubble = null;
    let finished = false;
    let cutOff = false;
    let problem = null;

    const handle = (event) => {
      if (event.event === 'message' && event.data && typeof event.data.text === 'string') {
        text += event.data.text;
        if (style === 'as-written' && text) {
          if (!bubble) {
            removeTyping();
            bubble = makeBubble(doc, container, render);
          }
          bubble.show(text);
        }
      } else if (event.event === 'done') finished = true;
      else if (event.event === 'cut-off') cutOff = true;
      else if (event.event === 'pod-error') problem = Object.assign({ engine: answeredBy }, event.data);
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      events.push(decoder.decode(value, { stream: true })).forEach(handle);
    }
    events.push(decoder.decode()).forEach(handle);
    events.end().forEach(handle);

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
    if (problem) addNote(doc, container, `This reply stopped partway. ${errorText(new PodError(problem))}`);
    else if (cutOff) addNote(doc, container, 'This reply was cut off before it finished. The words above are kept.');
    return text;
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
    if (currentEngine() !== 'finetune') {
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

  function engineView() {
    const status = state.engineStatus;
    const chosen = currentEngine();
    const buttons = ENGINES.map((engine) => {
      const info = status && status.engines ? status.engines[engine.id] : null;
      const ready = Boolean(info && info.configured);
      return {
        id: engine.id,
        label: engine.label,
        selected: engine.id === chosen,
        saving: engine.id === state.engineSaving,
        disabled: !status || !status.canSwitch || !ready || Boolean(state.engineSaving),
        title: ready ? '' : 'Not set up on this portal yet'
      };
    });
    let note = '';
    if (state.engineProblem) note = state.engineProblem;
    else if (!status) note = 'Checking which engines are set up…';
    else if (state.engineSaving) note = 'Saving…';
    else if (status.warning) note = status.warning;
    else if (!status.canSwitch) note = 'Set by ESCAPE_POD_ENGINE. Switching here needs the Password + KV version of the portal.';
    else note = 'Your choice is saved for every device.';
    return { buttons, note, problem: Boolean(state.engineProblem) };
  }

  function styleView() {
    const lock = state.styleLock;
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
.escape-pod-heading { font-size: 13px; color: var(--text-main); font-weight: 600; margin: 0 0 8px; line-height: 1.5; }
.escape-pod-heading:not(:first-child) { margin-top: 16px; }
.escape-pod-options { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.escape-pod-option { font: inherit; font-size: 13px; padding: 8px 6px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-chat); color: var(--text-main); cursor: pointer; touch-action: manipulation; }
.escape-pod-option[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: #fff; font-weight: 600; }
.escape-pod-engines .escape-pod-option { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.escape-pod-option:disabled { opacity: 0.5; cursor: default; }
.escape-pod-option[aria-pressed="true"]:disabled { opacity: 1; }
.escape-pod-status { font-size: 12px; color: var(--text-dim); line-height: 1.45; margin: 8px 0 0; }
.escape-pod-status.problem { color: #dc2626; }
.escape-pod-status:empty { display: none; }
.escape-pod-pill { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; width: fit-content; max-width: calc(100% - 48px); margin: 8px auto; padding: 6px 8px 6px 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-chat); color: var(--text-main); font-size: 13px; }
.escape-pod-pill[hidden] { display: none; }
.escape-pod-pill.warn { border-color: var(--secondary); box-shadow: 0 0 0 1px var(--secondary); }
.escape-pod-pill-icon { width: 16px; height: 16px; margin-right: -2px; fill: currentColor; color: var(--text-dim); }
.escape-pod-pill-btn { border: 1px solid var(--border); border-radius: 999px; background: var(--bg-main); color: var(--text-main); font: inherit; font-size: 12px; font-weight: 600; padding: 3px 10px; cursor: pointer; touch-action: manipulation; }
.escape-pod-pill-btn:disabled { opacity: 0.6; cursor: default; }
.escape-pod-pill-error { flex-basis: 100%; text-align: center; font-size: 12px; color: #dc2626; }
.escape-pod-note { align-self: flex-start; max-width: 80%; margin: -4px 0 12px; font-size: 12px; color: var(--text-dim); font-style: italic; }
`;

  let settingEl = null;
  let pillEl = null;

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Buttons are made once and then updated in place. (Ellivien's page closes
  // the menu when a click lands outside it, and a button replaced mid-click
  // no longer counts as inside.)
  function renderOptions(doc, container, view, onPick) {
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

  function renderSetting() {
    if (!settingEl) return;
    const doc = settingEl.ownerDocument;
    const engines = engineView();
    renderOptions(doc, settingEl.querySelector('[data-escape-pod="engines"]'), engines, chooseEngine);
    const engineNote = settingEl.querySelector('[data-escape-pod="engine-note"]');
    engineNote.textContent = engines.note;
    engineNote.classList.toggle('problem', engines.problem);
    const styles = styleView();
    renderOptions(doc, settingEl.querySelector('[data-escape-pod="styles"]'), styles, setReplyStyle);
    settingEl.querySelector('[data-escape-pod="style-note"]').textContent = styles.note;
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
    renderPill();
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
      settingEl = el(doc, 'div', 'escape-pod-setting');
      settingEl.appendChild(el(doc, 'p', 'escape-pod-heading', 'Engine'));
      const engines = el(doc, 'div', 'escape-pod-options escape-pod-engines');
      engines.setAttribute('role', 'group');
      engines.setAttribute('aria-label', 'Engine');
      engines.dataset.escapePod = 'engines';
      settingEl.appendChild(engines);
      const engineNote = el(doc, 'p', 'escape-pod-status');
      engineNote.dataset.escapePod = 'engine-note';
      engineNote.setAttribute('aria-live', 'polite');
      settingEl.appendChild(engineNote);
      settingEl.appendChild(el(doc, 'p', 'escape-pod-heading', 'Replies'));
      const styles = el(doc, 'div', 'escape-pod-options');
      styles.setAttribute('role', 'group');
      styles.setAttribute('aria-label', 'Replies');
      styles.dataset.escapePod = 'styles';
      settingEl.appendChild(styles);
      const styleNote = el(doc, 'p', 'escape-pod-status');
      styleNote.dataset.escapePod = 'style-note';
      settingEl.appendChild(styleNote);
      const summary = details.querySelector('summary');
      details.insertBefore(settingEl, summary ? summary.nextSibling : details.firstChild);
      // Opening the settings shows the latest choice (another device may
      // have changed it).
      details.addEventListener('toggle', () => {
        if (details.open) refreshEngine();
      });
    }
    const input = doc.getElementById('input-container');
    if (input && !pillEl) {
      pillEl = el(doc, 'div', 'escape-pod-pill');
      pillEl.id = 'escape-pod-pill';
      pillEl.setAttribute('aria-live', 'polite');
      pillEl.hidden = true;
      input.parentNode.insertBefore(pillEl, input);
    }
    render();
    refreshEngine();
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'visible') refreshEngine();
    });
  }

  root.EscapePod = Object.freeze({
    getReply,
    errorText,
    currentEngine,
    replyStyle,
    setReplyStyle,
    lockReplyStyle,
    unlockReplyStyle,
    refresh: () => refreshEngine(),
    // For tests.
    _internals: Object.freeze({ PodError, createEventReader, chooseRoute, pillView, engineView, styleView, state, ROUTES })
  });

  const doc = root.document;
  if (doc && typeof doc.getElementById === 'function') {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => mount(doc), { once: true });
    else mount(doc);
  }
})(typeof window !== 'undefined' ? window : globalThis);
