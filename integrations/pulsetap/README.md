# Optional: the "awake" notification, with Ellivien PulseTap

**Only if your portal already has [Ellivien PulseTap](https://github.com/ellivien/ellivien-pulsetap)
working.** Without PulseTap, skip this page: nothing here needs installing,
and the fine-tune's pill in the portal still shows when it's awake.

## What it does

Waking the Azure fine-tune takes a few minutes. When you tap **Wake**, the Pod
watches for it in the background, and as soon as the fine-tune answers, it
sends a notification to the phones and browsers you've subscribed in
PulseTap:

- **Title:** "Robin is awake" (your `PULSETAP_COMPANION_NAME`), or "The
  fine-tune is awake" without it.
- **Text:** "Ready to talk · 28 min left", with the minutes it has left. A
  GPT-4.1 fine-tune on free hosting has no minutes, so it says just "Ready to
  talk".
- **Tapping it** opens the portal.

It's a status notice, not something the companion chose to say, so it isn't
saved to PulseTap's inbox or its delivery record. It uses PulseTap's own saved
subscriptions, keys, sender and icon, and removes expired subscriptions the
way PulseTap does.

It comes even when PulseTap is turned off. That's on purpose: you asked for
it by tapping **Wake**, and PulseTap's off switch is for the companion's own
messages. To stop it on one phone or browser, unsubscribe that device in
PulseTap.

## Lab chats and PulseTap

The Lab is for testing: its chats can use their own prompt and engine, so
they may or may not be your companion.
PulseTap remembers the chat you're in, so the Pod keeps the Lab out of it:

- **While you're in the Lab, PulseTap keeps the last normal chat it saw.** Its
  next message is based on that chat, never on a Lab test.
- **A PulseTap never lands in a Lab chat.** If one would, it goes to your most
  recently used normal chat instead. With no normal chat at all, it isn't
  added: open a normal chat, then add it from PulseTap's inbox.

PulseTap's own code isn't changed: the Pod steps in front of two of its
steps in the page, and only in the Lab. It finds them by name:

- `queuePulseTapContextSync()`, the name PulseTap's guide gives the step
  that saves the recent chat.
- `addPulseTapMessageToCurrentThread(pulseTap)`, the step that adds a
  PulseTap from the inbox to a chat. **PulseTap's guide leaves this one to
  each install, so when installing PulseTap, use this name:** a global
  function (not inside a module) that adds the PulseTap to the chat named by
  `pulseTap.threadId`, or to the open chat when that chat doesn't exist.
  The Pod changes `pulseTap.threadId` to send a PulseTap away from the Lab.
  If PulseTap is already installed under another name, rename it.

If an install names them differently, nothing breaks, but the Lab isn't
kept out of that step.

One side effect: chatting in the Lab doesn't count as chatting for PulseTap,
so it may reach out while you're testing, as it might while you're away. Its
message still goes to a normal chat.

## It turns on by itself

There's nothing to copy or paste. The Pod looks for PulseTap's own file
(`netlify/functions/pulsetap-common.cjs`) next to its functions, and sends the
notification when all of these are true:

- PulseTap is installed in the portal;
- PulseTap's `PULSETAP_VAPID_PUBLIC_KEY` and `PULSETAP_VAPID_PRIVATE_KEY` are
  set in Netlify;
- the portal has a password (the Password + KV Sync version), which the
  fine-tune's Wake / Sleep switch needs anyway; and
- the site's Netlify plan includes background functions, which Netlify's
  current Free, Personal and Pro plans do. On an older plan without them,
  there's simply no notification.

If any of these is missing, the Pod skips the notification quietly, and
waking works as usual.

## How it works

`escape-pod-finetune-watch-background.mjs` is a Netlify background function
(it can run for up to 15 minutes). After a wake starts, the Pod calls it with
a two-minute pass signed by the portal's own sign-in secret. It then sends the
fine-tune a one-word test message every 15 seconds, for up to 12 minutes,
until it answers.

If the portal was open and on screen on any device in the last 45 seconds,
there's no notification: you can already see the pill turn to awake. That's
why the check below says to close the portal first.

A test message sent before the fine-tune exists gets a "not
found" reply from Azure; one sent after it's ready is billed like any other
one-word message.

The watcher always reports success to Netlify, because Netlify retries a
background function that fails, and a retry would start another round of
test messages.

## Checks

1. Subscribe a phone in PulseTap, tap **Wake**, close the portal, and wait:
   the notification arrives when the pill would say the fine-tune is awake.
2. Tapping the notification opens the portal.
3. With `PULSETAP_COMPANION_NAME` set, the title uses that name.
4. On a portal without PulseTap, waking works as before and nothing else
   changes.
