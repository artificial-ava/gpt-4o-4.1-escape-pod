# Installing the Escape Pod in an Ellivien portal

The detailed guide for the person or coding AI doing the install. Read
[`../../INSTALL-WITH-AI.md`](../../INSTALL-WITH-AI.md) first: it has the rules
(backup, no deploying or spending without the owner's approval).

Works with both versions of the
[Ellivien OpenAI Companion Portal](https://github.com/ellivien/ellivien-openai-portal),
tested at releases v0.1.3 (commit `f850e82`) and v0.1.5, its current
release (commit `bf323af`): the basic `index.html`, and
`Password + KV Sync - Activate Later/`. Install into **both**: that folder
replaces the basic portal when it's activated, and Ellivien's own tests check
both pages. Both work with or without
[Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode)
(tested at commits `618e45c` and `849694d`; see
[`../voice-mode/README.md`](../voice-mode/README.md)).

## 1. Copy the server files

Copy these from the Pod into the portal's `netlify/functions/` folder, next
to its own `openai-proxy.js` and `openai-model-config.js`:

- the whole `netlify/functions/_escape-pod/` folder (the shared code; Netlify
  doesn't turn an underscore folder into a public function);
- `escape-pod-stream.mjs`, `escape-pod-engine.mjs`,
  `escape-pod-finetune.mjs`, `escape-pod-finetune-scheduled.mjs`,
  `escape-pod-local-check.mjs`, `escape-pod-local-warmup.mjs`; and
- `escape-pod-finetune-watch-background.mjs`. (Before Pod 1.1.0 this was
  `escape-pod-finetune-watch-background.js`: when updating, delete that old
  file, or Netlify finds two functions with the same name.)

Do the same in `Password + KV Sync - Activate Later/netlify/functions/`, which
has its own copy of the portal's functions.

Don't change or replace any of the portal's own functions. The Pod reads the
portal's `openai-model-config.js` to build OpenAI requests exactly the way the
portal does, so it must be one folder up from `_escape-pod/`.

`escape-pod-finetune-scheduled.mjs` runs every minute on the published site
(Netlify runs scheduled functions only there). It never wakes anything; it
puts the fine-tune to sleep when it's been quiet, and does nothing at all
unless the fine-tune switch is set up.

## 2. Copy the browser file

Copy `src/browser/escape-pod.js` into the portal next to each `index.html`
(the basic one and the one in `Password + KV Sync - Activate Later/`), so the
site serves it at `/escape-pod.js` whichever is deployed.

Copy the Pod's `LICENSE` and `NOTICE` next to each one too, renamed
`ESCAPE-POD-LICENSE` and `ESCAPE-POD-NOTICE`: the portal has its own `LICENSE`
and `NOTICE`, which stay as they are.

## 3. Make the nine edits to `index.html`

[`index-html-edits.txt`](index-html-edits.txt) lists them, each as an exact
"find" and "replace with". Edit 1 hands every reply to the Pod, so the page
needs `escape-pod.js` beside it: without that file, chat stops working.
Edits 2 to 9 check that the Pod loaded, and do nothing without it. With Voice Mode, the reply code is in
`sendPortalTurn()` rather than `sendMessage()`, and Edits 1 and 2 have a
"with Voice Mode" version for it. Ellivien's current portal has its own
version of Edits 1 and 2 too ("current portal"), and so does the current
portal with Voice Mode wired in as tested ("current portal with Voice
Mode"). The script picks the one that matches. Voice Mode is wired
differently in each portal: if the script stops at Edit 1 or 2 on a page
with Voice Mode, see [`../voice-mode/README.md`](../voice-mode/README.md).
With Voice Mode, the script also checks that a cancelled spoken turn keeps
its recording backup, and shows the line to change in Voice Mode's own files
if it doesn't. To apply them all at once, on both pages (run from the Pod's
folder):

```bash
node scripts/apply-index-edits.mjs path/to/portal/index.html
node scripts/apply-index-edits.mjs "path/to/portal/Password + KV Sync - Activate Later/index.html"
```

It changes the file only if every edit's "find" text matches exactly once
(or the edit is already there), and says which one didn't otherwise. If one
doesn't match, the page has changed since the Pod was written: stop and
compare by hand rather than forcing it.

### Ellivien's own tests and release zip

Two things in her portal look for the page exactly as she wrote it.

- **One of her tests** checks both pages for the reply line that Edit 1
  replaces, so it fails after the edits. That's expected. In her
  `verify-portal.test.mjs`, in the test "both interfaces expose and send the
  two independent controls", change this one line:

  ```js
  assert.match(html, /data\.message \|\| data\.choices\?\.\[0\]\?\.message\?\.content/);
  ```

  to this, which accepts her reply line or the Pod's, so it passes whether
  or not a page has the Pod:

  ```js
  assert.match(html, /data\.message \|\| data\.choices\?\.\[0\]\?\.message\?\.content|window\.EscapePod\.getReply/);
  ```

- **Her release packager** (`scripts/release-files.cjs`) lists the files that
  go into a release zip of the portal. Always add `escape-pod.js`,
  `ESCAPE-POD-LICENSE` and `ESCAPE-POD-NOTICE` to its `included` list. Her
  GitHub setup builds a zip to check it for every pull request and push to
  `main`, and publishes one for each version tag, and a portal built from a zip without `escape-pod.js` can't chat
  (Edit 1 needs it). Deploying a folder to Netlify doesn't use the packager.

## 4. Merge the Worker route (Password + KV Sync version)

[`cloudflare-worker-escape-pod-route.txt`](cloudflare-worker-escape-pod-route.txt)
is a short block for the portal's existing Cloudflare Worker, merged into its
authenticated `/api/*` section next to the thread routes. It stores two small
values (the chosen engine and the fine-tune's timer) in the existing
`PORTAL_STORAGE` namespace, behind the Worker's existing sync-token check. It
is not a whole Worker, and needs no new Worker, namespace or secret.

Deploying the changed Worker is a live change: get the owner's approval
first.

The basic version has no Worker: skip this step. Its engine is set with
`ESCAPE_POD_ENGINE` in Netlify instead of in Settings.

## 5. Add the settings

Add the settings for the engines the owner wants in Netlify (Project
configuration → Environment variables). Every one is explained in
[`../../.env.example`](../../.env.example). Never put real values in the
repository.

## 6. Optional extras

- **MemFrags:** see [`../memfrags/README.md`](../memfrags/README.md).
- **PulseTap:** nothing to do; see [`../pulsetap/README.md`](../pulsetap/README.md).
- **Voice Mode:** nothing extra to do; see [`../voice-mode/README.md`](../voice-mode/README.md).
- **A local model:** see [`../../docs/local-model.md`](../../docs/local-model.md).

## Checks

Run the Pod's tests (`npm test` in the Pod) and the portal's own tests. Then,
on a local copy or an owner-approved preview:

1. The sidebar's settings start with an **Engine** block, and a **Go to the
   Lab** button sits above the thread search.
2. With OpenAI and **All at once**, a message is answered exactly as before.
3. With **As it's written**, words appear as they arrive.
4. An engine without its settings is greyed out and names what's missing.
5. A failed reply shows a sentence saying what happened.
6. In the Lab, a new chat appears only in the Lab's list, and the main list
   is unchanged when you go back.
7. With speed test mode on (in the Lab), a small line under each reply shows
   its times, and it's still there after reloading the page.
8. Password + KV Sync version: choosing an engine, then reloading on another
   device, shows the same engine; and a signed-out request to
   `/.netlify/functions/escape-pod-engine` answers 401.
9. Existing thread sync still works on two devices.
10. With Voice Mode: a spoken message is answered by the chosen engine, the
    reply has its read-aloud button, and closing voice mode while it's
    being written stops it.
11. Only if the portal's OpenAI engine is `gpt-5.6-sol`: with **Use Flex
    processing** ticked, an OpenAI
    message is answered as before (OpenAI's usage page shows it as Flex). If
    Flex is busy, Ellivien's "Flex is busy" box appears and nothing retries
    by itself.

The Worker route has its own checks at the end of its file.
