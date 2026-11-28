# GPT-4o Escape Pod

An open-source add-on for Ellivien companion portals that lets a companion run
on four engines — **OpenAI**, **Azure OpenAI**, **an Azure fine-tune** or **a
local model on your own computer** — chosen from the portal's Settings, with a
**Lab** for trying them side by side.

OpenAI has announced that GPT-4o leaves its API on 14 January 2027. The Pod
gives a companion somewhere to go, without changing the portal's chats,
prompt, sign-in or sync:

- **Azure** offers the unchanged `gpt-4o-2024-11-20`. Microsoft lists its
  retirement as 14 April 2027.
- **An Azure fine-tune** of `gpt-4o-2024-08-06` is your own copy of the model.
  Once created, fine-tuned deployments have shown a retirement date of April
  2028 in Azure, later than Microsoft's public table (1 October 2027). Check
  the date your own deployment shows before relying on it.
- **A local model** runs on your own computer and has no end date.

The Pod is not affiliated with or endorsed by OpenAI or Microsoft.

## Best fit: an existing Ellivien portal

The Pod is built for the
[Ellivien OpenAI Companion Portal](https://github.com/ellivien/ellivien-openai-portal)
and was tested against its latest version (commit `7f8eeb1`), in both the
basic `index.html` and the **Password + KV Sync** version.

| | Basic version | Password + KV Sync version |
| --- | --- | --- |
| Azure, fine-tune and local model replies | ✓ (engine set in Netlify) | ✓ |
| Choosing the engine in Settings, saved for every device | — | ✓ |
| The fine-tune's Wake / Sleep switch | — | ✓ |
| The Lab, with its own engine choice | Lab uses the portal's engine | ✓ |

It reuses the portal's existing Netlify site, sign-in, Cloudflare Worker and
sync token. It adds no database, account, Worker or password of its own.

## I am not technical. Can I still use this?

Yes. Give this repository and a recoverable copy of your portal to a capable
coding AI, then use this prompt:

> Please add the GPT-4o Escape Pod to my existing Ellivien companion portal
> using this repository.
>
> Read `INSTALL-WITH-AI.md` and `integrations/ellivien-portal/README.md`
> first. Preserve my existing model, prompt, sign-in, hosting, interface and
> conversations. Reuse my existing Netlify site, Cloudflare Worker,
> `PORTAL_STORAGE` KV binding and sync token. Do not create another Worker,
> KV namespace, database, password or account. Make a recoverable backup,
> work locally first, run the repository and portal tests, and do not deploy,
> create Azure resources or spend money without my explicit approval.

Never put real keys, prompts or conversations in a repository or an attached
ZIP.

## What the owner gets

- **An Engine choice in Settings:** OpenAI, Azure, Fine-tune or Local model.
  An engine that isn't set up is greyed out and names the settings it's
  missing. A message never quietly goes to a different engine.
- **Replies: All at once or As it's written.** OpenAI replies shown all at
  once use the portal's own route, exactly as before. Everything else streams
  through the Pod, with a "still reading" ping so slow local models aren't cut
  off by Netlify, and a clean "cut off" note if a reply runs out of time.
- **A Wake / Sleep switch for the fine-tune.** Azure bills a fine-tuned
  deployment by the hour while it exists, so the Pod creates it when you wake
  it and deletes it when you're done: after a few quiet minutes, or when the
  day's minutes run out. A daily allowance (30 minutes, rolling over to at
  most 60) keeps the cost predictable.
- **A local model that starts fast.** The Pod lays out every request so the
  model can reuse what it has already read: the parts that change go next to
  the newest message, older messages drop off a chunk at a time instead of
  one by one, and the chat is read ahead of time after every reply
  (warm-ups). See [`docs/local-model.md`](docs/local-model.md).
- **The Lab:** its own chats, prompt and engine, so you can try a model or a
  prompt without touching your main chats. Lab chats are named after the
  local model ("Gemma 4 26B-A4B #2"). Speed test mode times every reply, with
  the local model's own reading and writing numbers, and exports a chat's
  results as Markdown. "Check the local model" tests the whole path, step by
  step. While you're in the Lab, the sidebar says so: "New Lab thread" and
  "Lab settings".
- **Your portal's language.** Everything the Pod adds follows the Interface
  language you chose in Ellivien's settings, in all 13 of its languages. The
  translations were written by Claude; corrections from native speakers are
  welcome. Speed-test exports stay in English, so results can be compared.

## Optional extras

- **[Ellivien PulseTap](https://github.com/ellivien/pulsetap):** if your portal
  has it, the Pod sends a "your companion is awake" notification when the
  fine-tune finishes waking. It turns on by itself. See
  [`integrations/pulsetap/README.md`](integrations/pulsetap/README.md).
  It uses a Netlify background function, which Netlify's current plans
  include; on an older plan without them, there's simply no notification.
  PulseTap's own proactive messages don't go through the Pod: they always
  use PulseTap's own OpenAI model (`PULSETAP_MODEL`), whatever engine the
  companion is on. If that model is GPT-4o, change it before OpenAI retires
  GPT-4o on 14 January 2027.
- **[Ellivien MemFrags](https://github.com/ellivien/ellivien-memfrags):** if
  your portal has it, connect it so replies through the Pod get your memory
  fragments too, laid out the fast way for a local model, with a MemFrags
  switch in the Lab. See
  [`integrations/memfrags/README.md`](integrations/memfrags/README.md).
- **Ellivien Three-Tier Context** isn't connected to the Pod's engines yet.
  If you use it, keep it on OpenAI with "All at once", where it works as
  before.

## Setting up the engines

- **OpenAI** works as the portal always has. Nothing to set up.
- **Azure:** follow Ellivien's
  [How to Keep GPT-4o Until April 2027](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2027.html)
  steps 1 to 6 to create the `gpt-4o-2024-11-20` deployment, then
  [`docs/azure.md`](docs/azure.md) to connect it through the Pod instead of
  her Part Two.
- **The fine-tune:** follow Ellivien's
  [How to Keep GPT-4o Until April 2028](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2028.html)
  to prepare your examples and train your own model from
  `gpt-4o-2024-08-06`. Her guide creates a deployment only briefly, to see
  its retirement date, then deletes it, because a fine-tuned deployment is
  billed by the hour while it exists. The Pod's **Wake / Sleep** switch then
  does that for you each time you chat: it creates the deployment on Wake and
  deletes it when you're done. To set that up (a login for the Pod that can
  manage deployments on that one Azure resource, and its settings), follow
  [`docs/finetune-switch.md`](docs/finetune-switch.md).
- **A local model:** follow [`docs/local-model.md`](docs/local-model.md).

### Choosing your fine-tune minutes

Three settings decide how long the fine-tune can be awake:

| Setting | What it controls | If not set |
| --- | --- | --- |
| `FINETUNE_DAILY_MINUTES` | Minutes added each day | 30 |
| `FINETUNE_MAX_MINUTES` | The most minutes that can be saved up; unused minutes roll over until they reach this | 60 |
| `FINETUNE_IDLE_MINUTES` | Quiet minutes before it goes to sleep by itself | 10 |

For example, with the defaults: use 10 minutes today, and tomorrow you have
50 (20 left over, plus 30). Use none for two days and it stops at 60. For no
rollover, set the maximum to the same number as the daily minutes (30 and
30). To save up for longer chats, raise the maximum (for example 20 a day,
up to 120).

Azure bills the fine-tune's hosting by the hour for as long as the
deployment exists, so these minutes are what decide the cost. The Pod counts
them from the moment you tap Wake, including the few minutes it takes to
wake. Check Microsoft's current hourly price for your region before
choosing.

## Settings

Every setting is listed, with what it does, in [`.env.example`](.env.example).
Add the ones you need in Netlify (Project configuration → Environment
variables), never in a file in your repository.

Set `FINETUNE_TIME_ZONE` to your own time zone (for example
`America/New_York`), so the fine-tune's daily minutes reset at your midnight.

## Development

No runtime dependencies. Node 18 or newer.

```bash
npm test
```

The tests use made-up conversations and fake providers, make no network
calls and spend nothing. `test/browser/demo-server.mjs` runs a copy of an
Ellivien portal with the Pod installed and everything outside faked, for
looking at it in a real browser.

## Privacy and safety

- Keys stay in Netlify's settings and are used only on the server.
- Switching engines, waking the fine-tune and the Lab's engine choice need
  the portal's password (the Password + KV Sync version).
- The Pod adds no analytics, cookies or tracking.
- Messages go only to the engine you chose. With a local model, they travel
  from Netlify to your own computer through the tunnel you set up.
- See [`SECURITY.md`](SECURITY.md).

## Project status

Version 1.0.0, not yet released. See [`CHANGELOG.md`](CHANGELOG.md) and
[`RELEASE-ACCEPTANCE.md`](RELEASE-ACCEPTANCE.md).

## Authorship and licence

Created by [artificial-ava](https://github.com/artificial-ava) on GitHub. Licensed under the Apache License 2.0; see `LICENSE` and
`NOTICE`, which also credit the Ellivien code the tests use. "Ellivien" is
named only to describe the portals this add-on works with.
