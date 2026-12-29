// Ellivien's current portal (v0.1.5) with Voice Mode, as a coding AI wired it
// in: a shared sendPortalTurn() for typed and spoken messages, Voice Mode's
// stop signal kept in activeTurnSignal, and errors worded by
// replyFailureNotice(). The "current portal with Voice Mode" versions of
// Edits 1 and 2 are applied to that real code, and the result is run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { applyEdits, readEdits, voiceBackupNote } from '../scripts/apply-index-edits.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/ellivien/${name}`, import.meta.url), 'utf8');
const PAGES = [
  { name: 'basic', voice: fixture('voice-mode-current-basic.js.txt'), threadFns: fixture('thread-functions-basic.js.txt'), timestamps: false },
  { name: 'Password + KV', voice: fixture('voice-mode-current-password-kv.js.txt'), threadFns: fixture('thread-functions-password-kv.js.txt'), timestamps: true }
];
const pageOf = (version) => `<html><body><script>\n${version.voice}\n${version.threadFns}\n</script>\n</body>\n</html>\n`;
const plain = (value) => JSON.parse(JSON.stringify(value));

test('all nine edits apply to the Voice Mode pages, using the Voice Mode versions, and a second run changes nothing', () => {
  const edits = readEdits();
  for (const version of PAGES) {
    const page = pageOf(version);
    // Edit 1's plain "current portal" version is inside the Voice Mode one:
    // both match, and the more specific one is used.
    const matching = edits[0].finds.filter((find) => page.includes(find));
    assert.equal(matching.length, 2, version.name);
    const result = applyEdits(page);
    assert.deepEqual(result.problems, [], version.name);
    assert.equal(result.applied.length, 9);
    assert.match(result.html, /signal: activeTurnSignal \|\| undefined/);
    assert.match(result.html, /return window\.EscapePod \? window\.EscapePod\.errorText\(error, notice\) : notice;/);
    assert.doesNotMatch(result.html.slice(result.html.indexOf('async function sendPortalTurn')), /await requestReply\(/, 'the Pod gets the reply');
    assert.equal((result.html.match(/replyExtras\(\) : \{\}\), role: 'assistant'/g) || []).length, 1, 'the reply line is changed once');
    assert.equal(applyEdits(result.html).changed, false, 'a second run changes nothing');
    assert.deepEqual(applyEdits(result.html).problems, []);
  }
});

test('two different versions of an edit matching the same page is still refused', () => {
  const edits = readEdits();
  const both = `<html><body><script>\n${fixture('send-message-flex-basic.js.txt')}\n${fixture('send-message-basic.js.txt')}\n</script>\n</body>\n</html>\n`;
  const result = applyEdits(both, edits);
  assert.equal(result.changed, false);
  assert.match(result.problems.join(' '), /Edit 1 .*more than one version/);
});

// Her page, edited, with everything around the edited code faked.
function editedPage(version, getReply, { errorText } = {}) {
  const html = applyEdits(pageOf(version)).html;
  const from = html.indexOf('let activeTurnSignal = null;');
  const to = html.indexOf('\n};\n', html.indexOf('window.EllivienPortalVoiceHost = {')) + 4;
  const thread = { id: 't1', messages: [] };
  const shown = [];
  const typing = { removed: 0, remove() { this.removed += 1; } };
  const page = {
    input: { value: 'Hi there', disabled: false, style: {}, focus() {} },
    sendBtn: { disabled: false },
    flexToggle: { checked: false },
    flexVerified: true,
    currentThreadId: 't1',
    alert() {},
    messagesDiv: {},
    document: { querySelector: () => null },
    getCompanionSystemPrompt: () => 'You are a companion.',
    showCompanionPromptEditor() {},
    getCurrentThread: () => thread,
    displayMessage: (role, text, index, options) => shown.push({ role, text, speakable: options ? options.speakable : true }),
    updateThreadTitle() {},
    saveThreads() {},
    markThreadDirty: async () => {},
    renderThreadList() {},
    showTyping: () => typing,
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
      errorText: errorText || ((error, notice) => `Pod: ${error.message} (else: ${notice})`),
      systemPrompt: (main) => main,
      liveMessages: (messages, size) => (size === 0 ? messages : messages.slice(-size)),
      replyExtras: () => ({ speedTest: { totalMs: 1200 } })
    }
  };
  const context = vm.createContext(page);
  vm.runInContext(`${html.slice(from, to)}\nthis.sendMessage = sendMessage;`, context);
  return { context, page, thread, shown, typing, voice: page.window.EllivienPortalVoiceHost };
}

const replies = (message) => (thread) => thread.messages.filter((m) => m.role === 'assistant' && m.content === message);

test('a typed message: the Pod answers, the reply is saved (with the speed numbers), and no stop signal is passed', async () => {
  for (const version of PAGES) {
    let asked = null;
    const page = editedPage(version, async (options) => {
      asked = options;
      return 'Hello from the Pod';
    });
    await page.context.sendMessage();
    assert.equal(asked.signal, undefined, version.name);
    assert.equal(asked.thread, page.thread);
    assert.equal(asked.useFlex, false);
    assert.equal(typeof asked.chooseFlexRetry, 'function', 'her Flex dialog');
    const saved = replies('Hello from the Pod')(page.thread);
    assert.equal(saved.length, 1);
    assert.deepEqual(plain(saved[0].speedTest), { totalMs: 1200 });
    assert.equal(Boolean(saved[0].timestamp), version.timestamps);
    assert.deepEqual(page.shown.map((s) => s.role), ['user'], 'the Pod draws the reply itself');
    assert.equal(page.page.input.disabled, false);
  }
});

test('a spoken turn: Voice Mode’s stop signal reaches the Pod, and the reply comes back for Voice Mode to speak', async () => {
  for (const version of PAGES) {
    let asked = null;
    const page = editedPage(version, async (options) => {
      asked = options;
      return 'Spoken hello';
    });
    const controller = new AbortController();
    assert.equal(await page.voice.sendTurn('Hi', { signal: controller.signal }), 'Spoken hello', version.name);
    assert.equal(asked.signal, controller.signal);
    assert.equal(replies('Spoken hello')(page.thread).length, 1);
  }
});

test('closing voice mode mid-reply stops it: no reply saved, no error shown, and the page is ready again', async () => {
  for (const version of PAGES) {
    let started;
    const startedPromise = new Promise((resolve) => (started = resolve));
    const page = editedPage(version, (options) => new Promise((_, reject) => {
      started();
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('The reply was cancelled'), { name: 'AbortError' })), { once: true });
    }));
    const controller = new AbortController();
    const turn = page.voice.sendTurn('Hi', { signal: controller.signal });
    await startedPromise;
    controller.abort();
    assert.equal(await turn, '', version.name);
    assert.equal(page.thread.messages.filter((m) => m.role === 'assistant').length, 0, 'no reply left behind');
    assert.deepEqual(page.shown.map((s) => s.role), ['user'], 'no error bubble');
    assert.equal(page.typing.removed, 1, 'the typing dots go');
    assert.equal(page.page.sendBtn.disabled, false);
    assert.equal(page.page.input.disabled, false);
  }
});

test('a failure, typed or spoken, is worded by the Pod, with the page’s own words passed along, and is never read aloud', async () => {
  for (const version of PAGES) {
    const page = editedPage(version, async () => {
      throw new Error('boom');
    });
    await page.context.sendMessage();
    const typed = page.shown.at(-1);
    assert.equal(typed.role, 'assistant', version.name);
    assert.equal(typed.text, 'Pod: boom (else: Reply unconfirmed. You may still be charged. Check usage before resending.)');
    assert.equal(typed.speakable, false);
    await assert.rejects(page.voice.sendTurn('Hi', { signal: new AbortController().signal }), (error) => {
      assert.equal(error.code, 'portal-turn');
      assert.equal(error.message, typed.text, 'Voice Mode shows the same sentence');
      return true;
    });
    assert.equal(page.thread.messages.filter((m) => m.role === 'assistant').length, 0);
  }
});

test('her Flex dialog closes and counts as Cancel when voice mode closes, and that cancel leaves nothing behind', async () => {
  for (const version of PAGES) {
    const page = editedPage(version, async (options) => {
      // Flex comes back busy a moment later; by then voice mode has closed,
      // so her dialog answers Cancel without opening.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const choice = await options.chooseFlexRetry(900);
      assert.equal(choice, 'cancel');
      throw Object.assign(new Error('Cancelled. This Flex attempt was free.'), { name: 'PodError' });
    });
    const controller = new AbortController();
    controller.abort();
    // An already-closed voice turn is refused before anything is sent.
    await assert.rejects(page.voice.sendTurn('Hi', { signal: controller.signal }));
    const live = new AbortController();
    const turn = page.voice.sendTurn('Hi', { signal: live.signal });
    live.abort();
    assert.equal(await turn, '', version.name);
    assert.equal(page.thread.messages.filter((m) => m.role === 'assistant').length, 0);
  }
});

test('a page wired another way: the other seven edits can be made with --skip, leaving 1 and 2 for by hand', () => {
  const edits = readEdits();
  // Her current page, with the reply and the error shown some other way.
  const page = `<html><body><script>\n${fixture('send-message-flex-basic.js.txt')
    .replace("if (currentThreadId === thread.id) displayMessage('assistant', assistantMessage);", 'if (currentThreadId === thread.id) showReply(assistantMessage);')
    .replace("    displayMessage('assistant', notice);", '    showError(notice);')}\n${fixture('thread-functions-basic.js.txt')}\n</script>\n</body>\n</html>\n`;
  const refused = applyEdits(page, edits);
  assert.equal(refused.changed, false);
  assert.deepEqual(refused.problems.map((problem) => problem.slice(0, 6)), ['Edit 1', 'Edit 2']);
  const rest = applyEdits(page, edits, { skip: [1, 2] });
  assert.deepEqual(rest.problems, []);
  assert.equal(rest.applied.length, 7);
  assert.ok(!rest.applied.some((name) => /^Edit [12] /.test(name)));
  assert.equal(applyEdits(rest.html, edits, { skip: [1, 2] }).changed, false);
});

test('the install script checks that a cancelled spoken turn keeps its recording backup', () => {
  const voicePage = '<script type="module" src="./voice-mode/portal-voice.js"></script>';
  const glue = (condition) => `const completed = portal.sendTurn(turn.text, { signal }).then(async (reply) => {
          if (${condition}) await dictation.completeRecovery(recordingId).catch(() => {});
          return { id: 'reply-' + turn.id, text: reply };
        });`;
  // Glue that deletes the backup whenever voice mode closed after a turn.
  const note = voiceBackupNote(voicePage, glue('signal.aborted && recordingId'));
  assert.match(note, /deletes a turn's recording backup/);
  assert.match(note, /if \(signal\.aborted && recordingId\) await dictation\.completeRecovery/);
  // Glue that checks a reply came back: nothing to say.
  assert.equal(voiceBackupNote(voicePage, glue('signal.aborted && reply && recordingId')), '');
  // Glue that doesn't delete it when voice mode closes: nothing to say.
  assert.equal(voiceBackupNote(voicePage, 'const x = 1;'), '');
  // The glue file wasn't found: a reminder to check.
  assert.match(voiceBackupNote(voicePage, null), /Check that a cancelled spoken turn keeps its recording backup/);
  // No Voice Mode on the page: nothing to say.
  assert.equal(voiceBackupNote('<html></html>', null), '');
  // The wiring tested, as its glue first was.
  const hostPage = fixture('voice-mode-current-password-kv.js.txt');
  assert.match(voiceBackupNote(hostPage, glue('signal.aborted && recordingId')), /add "reply &&"/);
});
