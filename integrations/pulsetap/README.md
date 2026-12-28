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

PulseTap keeps the last few messages of whatever chat is open, so it has
something to base its next message on. If you've just been testing in the
Lab, that's the Lab chat, and a later PulseTap could mention your test. It
stops as soon as you use a normal chat again. The same goes for where a
PulseTap lands: opening one from a notification goes to the chat PulseTap
last saw, and adding one from the inbox puts it in the chat that's open, so
either can be a Lab chat. The Pod doesn't change this,
because it would mean changing PulseTap's own code in the page.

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
