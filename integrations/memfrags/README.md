# Optional: Ellivien MemFrags with the Escape Pod

**Only if your portal already has [Ellivien MemFrags](https://github.com/ellivien/ellivien-memfrags) working.**
Without MemFrags, skip this page: the Pod works without it and nothing here
needs installing.

## Why

MemFrags adds your memory fragments inside your portal's `openai-proxy`.
Replies that go through the Escape Pod (Azure, the fine-tune, the local model,
and OpenAI shown "As it's written") don't pass through that proxy, so without
this step they get no fragments.

## What it does

- **OpenAI, Azure and the fine-tune:** exactly what MemFrags does in your
  proxy. Fragments matched by your newest message go in one note right after
  the companion prompt.
- **The local model:** each fragment rides with the message that triggered
  it, as a labelled note in front of that message. A local model can skip
  re-reading the start of a chat it has already read, so the fragment is read
  once and reused after that, instead of making the model re-read the whole
  chat whenever a new fragment matches. It stays while that message is in the
  chat window. One fixed line at the top explains these notes; it's there from
  the first message, so a first fragment never changes the top of the chat.

It uses MemFrags' own matcher and the same fragment library and store your
proxy already uses. Nothing about MemFrags changes.

## Connecting it

Replace the contents of `netlify/functions/_escape-pod/hooks.cjs` with this,
changing the two `require` paths to wherever your portal keeps the MemFrags
files your `openai-proxy` already uses. The paths start from the Pod's
`_escape-pod/` folder, and MemFrags has no fixed install location (its own
repository keeps these files in `src/`). For example, if they're in
`netlify/functions/_memfrags/src/`, the paths are
`'../_memfrags/src/memory-fragment-utils.cjs'` and
`'../_memfrags/src/use-ellivien-cloudflare-kv-store.cjs'`. The example
below assumes they sit right in `netlify/functions/`:

```js
'use strict';

// GPT-4o & GPT-4.1 Escape Pod hooks, with Ellivien MemFrags connected.
const { withMemFrags } = require('./memfrags.cjs');

// The same MemFrags files your openai-proxy uses (adjust these two paths):
const memfrags = require('../memory-fragment-utils.cjs');
const { createEllivienCloudflareKvMemoryStore } = require('../use-ellivien-cloudflare-kv-store.cjs');

// The longest wait for the fragment store, so a slow store can't hold up a
// reply for long.
const LOAD_TIMEOUT_MS = 3000;
let store = null;

// The same store your proxy loads fragments from (your existing Cloudflare
// Worker and sync token; no new settings). It's made on first use, not when
// this file loads: MemFrags won't make it without those two settings, and a
// file that fails to load would stop every reply, not just the fragments.
function fragmentStore() {
  if (store) return store;
  if (!process.env.CLOUDFLARE_SYNC_WORKER_URL || !String(process.env.CLOUDFLARE_SYNC_TOKEN || '').trim()) return null;
  store = createEllivienCloudflareKvMemoryStore({
    fetchImpl: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) }),
    onLoadError: () => console.warn('[escape-pod] memory fragments could not be loaded; using the last copy')
  });
  return store;
}

async function prepareMessages(messages, { engine, memfragsOff } = {}) {
  // The Lab's MemFrags switch is off for this reply: leave fragments out.
  if (memfragsOff) return messages;
  const memoryStore = fragmentStore();
  if (!memoryStore) return messages; // the Cloudflare settings aren't there
  const fragments = await memoryStore.load();
  return withMemFrags(messages, { engine, fragments, memfrags });
}

// `memfrags: true` tells the Pod MemFrags is connected, so the Lab shows its
// MemFrags switch.
module.exports = { prepareMessages, memfrags: true };
```

If the store can't be reached for a moment (or takes over 3 seconds),
MemFrags' own store hands back its last copy (or none). If the Cloudflare
settings are missing, messages go without fragments. And if anything here
fails, the message is still sent without fragments. A memory store being briefly unreachable never stops
a conversation.

If your `hooks.cjs` already does something else (for another add-on), keep
that and add the MemFrags call to it.

## The Lab's MemFrags switch

Once connected, the Lab's settings show **MemFrags: Off / On** (on unless you
turn it off). With it off, Lab replies are sent without fragments, on every
engine, so you can compare a setup with and without them. It's saved on this
device, and each Lab reply's setup records whether MemFrags was on, as does
the speed-test export. Your main chats always use MemFrags as usual.

## Checks after connecting

1. With OpenAI and "All at once" (your own proxy), a fragment's trigger word
   still brings in its fragment, as before.
2. With "As it's written", Azure and the fine-tune, the same trigger brings in
   the same fragment.
3. With the local model, the same trigger brings in the fragment, and the
   reply after it still knows it while that message is in the chat window.
4. A partial word doesn't trigger a fragment (MemFrags' own rule).
5. With the fragment store unreachable, chat still works on every engine.
6. The Lab's settings show "MemFrags". With it off, the same trigger in a Lab
   chat brings in no fragment; main chats still get it.

For coding AIs: merge, don't replace. Keep the owner's existing hooks, paths,
model, prompt and settings, and test locally before anything is deployed.
