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
  plain sentence (for example "The fine-tune is asleep…"), and a signed-out
  reply brings up the portal's password screen.

## It turns on by itself

There's nothing extra to copy or paste. Install the Pod as usual
([`../ellivien-portal/README.md`](../ellivien-portal/README.md)): with Voice
Mode, the reply code lives in `sendPortalTurn()` instead of `sendMessage()`,
and Edits 1 and 2 have a **"with Voice Mode"** version for it. The install
script (`scripts/apply-index-edits.mjs`) picks the version that matches your
page.

The Pod adds the read-aloud button only if Voice Mode's
`addVoiceModeReadAloud` is on the page, and stops a reply only if Voice Mode
sends a cancel signal. Without Voice Mode, neither happens.

## Tested with

Ellivien Voice Mode at commit `849694d`, installed in a Password + KV Sync
portal the usual way: with `sendPortalTurn()`, the `EllivienPortalVoiceHost`
bridge and the read-aloud hook in `displayMessage()`. Voice Mode's portal
glue is written for each portal, so if your `sendPortalTurn()` reads
differently, Edit 1's "find" won't match and the install script stops. Then
compare by hand rather than forcing it.

## Worth knowing

- **Voice mode waits for the whole reply before speaking,** even with
  **As it's written**: the words still stream into the chat, but speech
  starts when the reply is finished.
- **A cancelled turn keeps your message.** The portal saves what you said
  before the reply starts (that's the portal's own behaviour), so cancelling
  leaves your message in the chat without an answer.

## Checks

1. Choose an engine other than OpenAI, open voice mode and speak: the chosen
   engine answers, and the reply has its read-aloud button.
2. With **As it's written**, close voice mode while a reply is being written:
   it stops, and no half reply is left in the chat.
3. Signed out, a spoken turn brings up the password screen.
4. Typed messages work as before, and old replies still have their read-aloud
   button after reloading the page.
5. On a portal without Voice Mode, everything works as before.
