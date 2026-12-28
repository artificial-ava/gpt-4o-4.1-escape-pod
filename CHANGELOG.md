# Changelog

## 1.1.0 (28 December 2026)

Works with Ellivien's portal from v0.1.4 (25 December 2026, with optional
Flex processing) to v0.1.5, her current release, as well as with v0.1.3.

### Added

- **Flex processing with every Pod route.** Ellivien's own **Use Flex
  processing** (OpenAI, `gpt-5.6-sol`) now works with All at once, As it's
  written and the Lab, and Flex being busy opens her own "Flex is busy" box:
  Retry Flex after the suggested wait, Standard once at full price (for that
  message only), or Cancel, up to three retries, never a retry by itself.
  Azure, the fine-tune and the local model ignore it.
- **Edits 1 and 2 have a "current portal" version** (one for both the
  basic and Password + KV pages), which the install script picks by itself.
  Pages from before 25 December 2026 use the other versions, as before.

### Changed

- **A Flex choice is never sent at full price instead.** If the portal's
  model can't use Flex (or the portal is from before 25 December 2026), the
  message is refused with a sentence saying why, and nothing is charged.
- **A Flex reply that stops without finishing** (Netlify's time limit, a
  lost connection) says you may still be charged and to check usage before
  resending, instead of "try again". Failures the Pod can't explain use
  Ellivien's own wording on her current portal.
- **Voice Mode on the current portal:** Edits 1 and 2 have a "current portal
  with Voice Mode" version, built and tested against a real install
  (Ellivien's v0.1.5, both pages). In a spoken turn, Voice Mode's stop signal
  stops the reply, leaving nothing behind, and errors, typed or spoken, get
  the Pod's wording. Voice Mode is wired differently in each portal, so the
  Voice Mode guide now says how to make Edits 1 and 2 by hand, and the
  install script has `--skip=1,2` for the other seven (and says so when it
  finds Voice Mode it doesn't know). When two versions of an edit match and
  one contains the other, the script now uses the more specific one.
- **A cancelled spoken turn keeps its recording.** With the Pod, closing voice
  mode stops the reply. The install script now checks Voice Mode's glue and
  shows the one-line change if it would delete the recording backup of a
  turn that got no answer.
- **The MemFrags guide's `hooks.cjs` makes the fragment store on first use,**
  with a 3-second limit. Before, it made it as the file loaded, and MemFrags
  refuses without the Cloudflare settings, so a missing setting would have
  stopped every reply through the Pod. Now messages just go without
  fragments.
- **A Lab chat opened right after entering the password** now shows the Lab's
  controls. Before, they stayed on the main side until a reload, because they
  were drawn behind the password screen, before any chat was open.
- **A reply that arrives after you've opened another chat** is saved to its
  own chat but no longer drawn in the one you're looking at, as on her page.
- **Only who said it and what was said go to the engine.** Saved messages
  keep their own notes (the Password + KV version's timestamps, the Lab's
  speed-test and setup notes), but OpenAI now refuses those with a 400
  ("Unknown parameter: 'input[1].timestamp'"), so every request, warm-ups
  included, carries a copy with just role and content. Speed lines and saved
  chats are unchanged.
- **The install guide covers Ellivien's own tests and release zip:** a
  one-line test update that passes with or without the Pod, and the Pod's
  files, always, in her release packager (her GitHub setup builds a zip for
  every pull request and push to `main`).
- **Install into both pages,** basic and Password + KV: the activation folder
  replaces the portal when it's activated, and her tests check both.
- **The guide now says plainly that Edit 1 needs `escape-pod.js`:** it hands
  every reply to the Pod, so without the file chat stops working. (It used to
  say every edit checks that the Pod loaded; only Edits 2 to 9 do.)
- **The Pod's licence files** go into a portal as `ESCAPE-POD-LICENSE` and
  `ESCAPE-POD-NOTICE`, next to the portal's own.
- **The demo server** says to point it at a portal without the Pod, uses a
  Worker that already has the route as it is, and has a "flexbusy" test word.
- An AI asked to install the Pod can summarise the changes briefly and carry
  on, then report every change afterwards.
- The tests now include her `sendMessage()` and `openai-model-config.js`
  from her current release, v0.1.5 (commit `bf323af`), alongside the earlier ones.

### Fixed

- **A slow fine-tune wake is no longer put to sleep halfway.** The quiet
  minutes counted from the Wake tap, so when Azure took more than 10 minutes
  to create the deployment, the Pod deleted it as idle. They now count from
  when it's awake, and the every-minute check notices that even with the
  portal closed. A wake Azure gives up on is put back to sleep, and the pill
  says so instead of "Waking…" forever.

- **The Lab stays out of PulseTap.** A Lab chat isn't the real companion, so
  while you're in the Lab, PulseTap keeps the last real chat as its context,
  and a PulseTap that would land in a Lab chat goes to your latest normal
  chat. PulseTap's own code isn't changed. See
  `integrations/pulsetap/README.md`.
- **A GPT-4.1 fine-tune on free hosting has no Sleep button.** Keeping it
  awake costs nothing, so once woken it simply stays awake. Its "awake"
  notification says "Ready to talk", without the minutes that free hosting
  doesn't have.
- **The PulseTap "awake" notification works however Netlify packs the
  functions.** Netlify packs each function on its own, and has more than one
  way of doing it. Its newer one included PulseTap's file with the watcher,
  but its older one left it out, so on some sites the notification never
  came. The watcher is now `escape-pod-finetune-watch-background.mjs`,
  with its link to PulseTap written out in full, and deploys either way,
  with PulseTap or without it. **When updating, delete the old
  `escape-pod-finetune-watch-background.js`** in both functions folders.

## 1.0.0 (15 December 2026)

The first release.

### Added

- **Four engines** for an Ellivien portal: OpenAI, Azure OpenAI (with an
  optional second region for the same model), an Azure fine-tune and a local
  model, chosen in Settings on the Password + KV Sync version or with
  `ESCAPE_POD_ENGINE`. An engine that isn't set up names its missing settings,
  and no message goes to another engine.
- **Streaming replies** ("As it's written") for every engine, with a
  "still reading" ping every 5 seconds and a clean cut-off just before
  Netlify's 60-second limit. "All at once" with OpenAI keeps using the
  portal's own route.
- **The fine-tune's Wake / Sleep switch:** creates the Azure deployment on
  Wake and deletes it after it's been quiet or the day's minutes run out,
  with a daily allowance that rolls over, a check every minute, and a cleanup
  of its deployment if one is left behind while it should be asleep.
- **GPT-4.1, and free hosting for a GPT-4.1 fine-tune.** GPT-4.1 works on
  OpenAI and Azure like GPT-4o. A fine-tune whose name starts with
  `gpt-4.1` uses Azure's Developer deployment type (no hourly fee) unless
  `FINETUNE_SKU` says otherwise: no minutes and no sleeping when quiet; the
  Pod rebuilds the deployment when Azure removes it after 24 hours,
  refreshes it once it's 20 hours old during 30 quiet minutes, and a message
  sent while it's asleep wakes it.
- **The local model, built for speed:** notes that change go next to the
  newest message, chunked trimming, warm-ups after each reply and when a chat
  opens, a wake-up ping while typing, and fixes for strict chat templates
  and half-emoji text.
- **The Lab:** its own chats, prompt (with "Reset to main prompt"), engine,
  Replies choice and chunked-trimming choice; Lab chats named after the local
  model; speed test mode with llama.cpp's own numbers, ↻ for messages that
  dropped older ones, and a Markdown export; and "Check the local model".
- **Optional extras:** an "awake" notification through Ellivien PulseTap, and
  a connector for Ellivien MemFrags (with a MemFrags switch in the Lab).
- **Works with Ellivien Voice Mode:** spoken turns go through the Pod's
  engine, replies keep Voice Mode's read-aloud button, closing voice mode
  stops a reply in progress, and the Pod's errors carry the status and plain
  message Voice Mode shows. Edits 1 and 2 have a "with Voice Mode" version,
  which the install script picks by itself. Portals without Voice Mode are
  unchanged.
- **The portal's 13 languages:** everything the Pod shows (buttons, notes,
  the fine-tune pill, errors and "Check the local model") follows Ellivien's
  Interface language setting. Speed-test exports stay in English. In the Lab,
  her "New thread" and "Display & context" read "New Lab thread" and "Lab
  settings".
- **Fresh devices:** tested with Ellivien's portal v0.1.3, whose fresh device
  restores every chat from the cloud by itself. If the newest chat restored
  is a Lab chat, a device that has never used the Lab opens on the main
  chats instead.
- Guides: `INSTALL-WITH-AI.md`, the portal integration guide, the local-model
  guide and `.env.example`.
