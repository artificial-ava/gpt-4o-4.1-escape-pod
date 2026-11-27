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
  chat window. One fixed line at the top explains these notes.

It uses MemFrags' own matcher and the same fragment library and store your
proxy already uses. Nothing about MemFrags changes.

## Connecting it

Replace the contents of `netlify/functions/_escape-pod/hooks.cjs` with this,
changing the two `require` paths to wherever your portal keeps the MemFrags
files your `openai-proxy` already uses:

```js
'use strict';

// GPT-4o Escape Pod hooks, with Ellivien MemFrags connected.
const { withMemFrags } = require('./memfrags.cjs');

// The same MemFrags files your openai-proxy uses (adjust these two paths):
const memfrags = require('../memory-fragment-utils.cjs');
const { createEllivienCloudflareKvMemoryStore } = require('../use-ellivien-cloudflare-kv-store.cjs');

// The same store your proxy loads fragments from (your existing Cloudflare
// Worker and sync token; no new settings).
const store = createEllivienCloudflareKvMemoryStore();

async function prepareMessages(messages, { engine } = {}) {
  const fragments = await store.load();
  return withMemFrags(messages, { engine, fragments, memfrags });
}

module.exports = { prepareMessages };
```

If the store can't be reached for a moment, MemFrags' own store hands back
its last copy (or none), and if anything here fails, the message is still
sent without fragments. A memory store being briefly unreachable never stops
a conversation.

If your `hooks.cjs` already does something else (for another add-on), keep
that and add the MemFrags call to it.

## Checks after connecting

1. With OpenAI and "All at once" (your own proxy), a fragment's trigger word
   still brings in its fragment, as before.
2. With "As it's written", Azure and the fine-tune, the same trigger brings in
   the same fragment.
3. With the local model, the same trigger brings in the fragment, and the
   reply after it still knows it while that message is in the chat window.
4. A partial word doesn't trigger a fragment (MemFrags' own rule).
5. With the fragment store unreachable, chat still works on every engine.

For coding AIs: merge, don't replace. Keep the owner's existing hooks, paths,
model, prompt and settings, and test locally before anything is deployed.
