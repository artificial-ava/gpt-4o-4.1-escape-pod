# Optional: Ellivien Voice Mode with the Escape Pod

**Only if your portal already has [Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode)
working.** Without Voice Mode, skip this page: nothing here needs installing,
and the Pod works exactly as it does without it.

## What it does

Voice Mode sends what you say through the same function as a typed message,
so with the Pod installed:

- **Spoken turns use the Pod's engine:** the one chosen in Settings, or the
  Lab's own engine in a Lab chat, the same as typed messages.
- **Replies keep their read-aloud button.** The Pod draws its own replies, so
  it adds Voice Mode's button itself, once the whole reply is in.
- **Cancelling stops the reply.** Closing voice mode, or talking over a reply
  that's still being written, stops it straight away, and the words drawn so
  far are taken away, as Voice Mode expects.
- **Errors make sense in voice mode too.** A failed reply shows the Pod's
  plain sentence (for example "The fine-tune is asleep…"). A signed-out reply
  says so ("You've been signed out. Reload the page and enter the portal
  password again."), as Ellivien's portal does for typed messages, and brings
  up the password screen only if the page's Voice Mode wiring has one to bring
  up.

## It turns on by itself

There's nothing extra to copy or paste. Install the Pod as usual
([`../ellivien-portal/README.md`](../ellivien-portal/README.md)). With Voice
Mode, the reply code usually lives in a function that typed and spoken
messages share (such as `sendPortalTurn()`), and Edits 1 and 2 have versions
for the wirings tested (below). The install script
(`scripts/apply-index-edits.mjs`) picks the version that matches your page.

**One thing to check in Voice Mode's own files.** Voice Mode keeps a backup
of each recording until a reply comes back, and a cancelled turn should keep
it (in Voice settings → Recovery). With the Pod, closing voice mode stops the
reply, and a cancelled spoken turn returns an empty reply. If the Voice Mode
glue (usually `voice-mode/portal-voice.js`) deletes the backup whenever voice
mode closed after a turn, it would delete the recording of an unanswered one.
The install script checks for this and shows the line to change: it should
also check that a reply came back, for example
`if (signal.aborted && reply && recordingId) …`. Any note in the Voice Mode
files (or the bridge in `index.html`) that says a reply is still saved when
voice mode closes is out of date after the Pod, too: update it to say that
closing voice mode stops the reply and keeps the recording.

The Pod adds the read-aloud button only if Voice Mode's
`addVoiceModeReadAloud` is on the page, and stops a reply only if Voice Mode
sends a cancel signal. Without Voice Mode, neither happens.

## Tested with

Voice Mode doesn't come with one fixed way of being wired into Ellivien's
portal: each install (usually by a coding AI) writes its own glue. Edits 1
and 2 have versions for two wirings that have been tested:

- **"current portal with Voice Mode":** Ellivien's portal v0.1.5 (both pages)
  with Voice Mode at commit `618e45c`, with a shared `sendPortalTurn()` for
  typed and spoken messages, Voice Mode's stop signal kept in
  `activeTurnSignal` by the `EllivienPortalVoiceHost` bridge, errors worded by
  `replyFailureNotice()`, and the read-aloud hook in `displayMessage()`.
- **"with Voice Mode":** a Password + KV Sync portal from before 25 December
  2026 with Voice Mode at commit `849694d`, where the bridge passes the stop
  signal into `sendPortalTurn()`.

## If the install script stops at Edit 1 or 2

Your page has Voice Mode wired some other way. Nothing has been changed.
Make Edits 1 and 2 by hand (or have your coding AI make them), then run the
script for the other seven:

```bash
node scripts/apply-index-edits.mjs --skip=1,2 path/to/portal/index.html
```

**Edit 1: get each reply from the Pod.** Wherever the page asks for the reply
and shows it (in `sendMessage()`, or the function typed and spoken messages
share), replace that with:

```js
const assistantMessage = await window.EscapePod.getReply({
  messages: apiMessages,              // what the page was about to send
  reasoningEffort: getReasoningEffort(),
  verbosity: getTextVerbosity(),
  useFlex: useFlexForMessage,         // her Flex choice for this message (current portal)
  chooseFlexRetry,                    // her "Flex is busy" dialog (current portal)
  thread,
  typing,
  container: messagesDiv,
  render: renderMessageMarkup,
  signal                              // Voice Mode's stop signal, in a spoken turn
});
```

- **Use whatever name the page has for each value** (`apiMessages`, `thread`,
  `typing` and so on). Leave out `useFlex` and `chooseFlexRetry` on a portal
  from before 25 December 2026.
- **Don't show the reply yourself.** `getReply()` draws it (with Voice Mode's
  read-aloud button) only if its chat is still open. Keep everything after
  it: saving the reply to the thread, and returning it to Voice Mode.
- **The stop signal:** pass the one Voice Mode gives the bridge's
  `sendTurn()` for this turn (in a typed message there's none). If Voice Mode
  closes mid-reply, `getReply()` stops and throws the cancel. Catch it when
  the signal has fired, and leave nothing behind: no reply saved, no error
  shown. Return an empty reply (`''`); Voice Mode has already moved on.
- **Keep the recording of a cancelled turn.** Voice Mode keeps a backup of
  each recording until a reply comes back, and a cancelled turn should keep
  it (in Voice settings → Recovery). If the Voice Mode glue deletes the
  backup after a turn, make sure it does so only when a reply actually came
  back, not for the empty one a cancelled turn returns.

**Edit 2: say what went wrong.** Wherever the page words or shows a failed
reply, typed or spoken, pass its own words through the Pod:

```js
const notice = window.EscapePod ? window.EscapePod.errorText(error, pageWords) : pageWords;
```

The Pod's own failures (an engine not set up, Flex busy, signed out) then get
its plain sentence, and anything else keeps the page's words.

Then check the list below.

## Worth knowing

- **Voice mode waits for the whole reply before speaking,** even with
  **As it's written**: the words still stream into the chat, but speech
  starts when the reply is finished.
- **A cancelled turn keeps your message.** The portal saves what you said
  before the reply starts (that's the portal's own behaviour), so cancelling
  leaves your message in the chat without an answer. Voice Mode also keeps
  that turn's recording in Voice settings → Recovery, as long as its glue
  deletes recordings only after a real reply (see above).

## Checks

1. Choose an engine other than OpenAI, open voice mode and speak: the chosen
   engine answers, and the reply has its read-aloud button.
2. With **As it's written**, close voice mode while a reply is being written:
   it stops, and no half reply is left in the chat.
3. Signed out, a spoken turn says you've been signed out and to reload,
   the same as a typed message. (If your Voice Mode wiring has its own
   password screen for this, it comes up.)
4. Typed messages work as before, and old replies still have their read-aloud
   button after reloading the page.
5. On a portal without Voice Mode, everything works as before.
