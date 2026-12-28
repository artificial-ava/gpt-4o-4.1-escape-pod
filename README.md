# GPT-4o & GPT-4.1 Escape Pod

An open-source add-on for the
[Ellivien OpenAI Companion Portal](https://github.com/ellivien/ellivien-openai-portal)
that lets a companion on GPT-4o or GPT-4.1 run on four engines — **OpenAI**, **Azure OpenAI**, 
**an Azure fine-tune** or **a local model on your own computer** — chosen from 
the portal's Settings, with a **Lab** for testing local models.

## Why

OpenAI has announced that GPT-4o and GPT-4.1 leave its API on 14 January
2027. The Pod gives a companion somewhere to go, without changing the
portal's chats, prompt, sign-in or sync.

**Azure** offers the unchanged `gpt-4o-2024-11-20` and `gpt-4.1-2025-04-14`,
both with a listed retirement of 14 April 2027.

**An Azure fine-tune of GPT-4o** (`gpt-4o-2024-08-06`) **or GPT-4.1**
(`gpt-4.1-2025-04-14`) is your own copy of the model. Once created,
fine-tuned deployments of both have shown a retirement date of April 2028 in
Azure, later than Microsoft's public table (1 October 2027 for GPT-4o, 14
October 2027 for GPT-4.1). Check the date your own deployment shows before
relying on it.

(Dates checked 27 November 2026. They can change, so check the links and 
the date on your own fine-tune deployment before relying on them.)

Once the API is gone, a **local model** is where your companion can go next. 
It runs on your own computer, so nothing retires it, and you can fine-tune it
to be your companion. But first, you have to pick which local model you will 
use. The Lab section of the Escape Pod gives you the ideal place to 
experiment with different local models and choose which one will work best. 

## What you get

- **An Engine choice in Settings:** OpenAI, Azure, Fine-tune or Local model.
  An engine that isn't set up is greyed out and names the settings it's
  missing. A message never quietly goes to a different engine.
- **Replies: All at once or As it's written,** for every  engine, OpenAI 
  included. With As it's written, the words appear as they arrive. With All 
  at once, the whole reply appears when it's finished.
- **A Wake / Sleep switch for the GPT-4o fine-tune.** Azure bills a GPT-4o
  fine-tune's deployment by the hour while it exists (Microsoft lists $1.70
  an hour for Standard), so the Pod creates it when you wake it and deletes
  it when you're done: after a few quiet minutes, or when the day's minutes
  run out. A daily allowance (30 minutes, rolling over to at most 60) keeps
  the cost predictable.
- **Free hosting for the GPT-4.1 fine-tune.** Azure lets a GPT-4.1 fine-tune
  use the free Developer deployment type: no hourly fee, only the per-token
  cost of each message. The catch is that Azure may remove a Developer
  deployment 24 hours after it's created. The Pod recognizes a GPT-4.1
  fine-tune by its name and rebuilds it for you: once it's 20 hours old, it
  refreshes it during a quiet half hour, so the 24 hours start again while
  you're not chatting, and if Azure removes it anyway, the Pod rebuilds it
  within a few minutes. A message sent while it's asleep wakes it. There's
  no daily allowance of minutes, because Azure hosts it for free.
- **A Lab to test the local model in.** Its own chats, prompt and engine, so
  you can try a model or a prompt without touching your main chats. Speed
  test mode times every reply, with the local model's own reading and
  writing numbers, and exports a chat's results. "Check the local model"
  tests the whole path, step by step.
- **The fastest a local model can be on your computer.** The Pod lays out
  every message so the model can reuse what it has already read:
  - **warm-ups:** after every reply, the model reads the chat ahead of time,
    so your next message only has to add what's new;
  - **chunked trimming:** older messages drop off a chunk at a time instead
    of one by one, so the start of the chat stays the same between drops;
  - **the parts that change go last:** the time and anything else that
    changes go next to your newest message, not at the top;
  - **a wake-up ping while you type,** so the portal's server is already
    running when you send;
  - **"still reading" pings,** so a slow first word isn't cut off by
    Netlify's time limit.
- **Your portal's language.** Everything the Pod adds follows the Interface
  language you chose in Ellivien's settings, in all 13 of its languages.
- **Flex processing, if your portal uses GPT-5.6 Sol:** Ellivien's own "Use
  Flex processing" works with every Pod route. See
  [Flex processing](#flex-processing).

This is fully compatible with the Ellivien OpenAI Companion Portal, in both
its basic and Password + KV Sync versions, with or without Ellivien Voice
Mode. It is not affiliated with or
endorsed by OpenAI or Microsoft.

## Compatibility

The Pod is built for the
[Ellivien OpenAI Companion Portal](https://github.com/ellivien/ellivien-openai-portal)
and was tested against its releases **v0.1.3** (commit `f850e82`) and her
**current release, v0.1.5** (commit `bf323af`), in both the basic
`index.html` and the **Password + KV Sync** version. The install script
recognises which one your page is.

| | Basic version | Password + KV Sync version |
| --- | --- | --- |
| Azure, fine-tune and local model replies | ✓ (engine set in Netlify) | ✓ |
| Choosing the engine in Settings, saved for every device | — | ✓ |
| The fine-tune's Wake / Sleep switch | — | ✓ |
| The Lab, with its own engine choice | Lab uses the portal's engine | ✓ |

**Using the Password + KV Sync version from before v0.1.3?** Update it to
[v0.1.3](https://github.com/ellivien/ellivien-openai-portal/releases/tag/v0.1.3)
first. It fixes a bug where a brand-new device made a blank chat before
trying to restore your chats from the cloud, so they never came back by
themselves.

**With Ellivien Voice Mode:** tested with
[Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode) at
commit `618e45c` on the current portal (v0.1.5), and at commit `849694d` on
an older one, each wired in with a shared `sendPortalTurn()`. Spoken
turns go through the Pod's engine like typed ones, replies keep their
read-aloud button, and closing voice mode stops a reply that's still being
written. Without Voice Mode, nothing changes.

**With Ellivien PulseTap:** tested with
[Ellivien PulseTap](https://github.com/ellivien/ellivien-pulsetap) at commit
`1439a29` on the current portal (v0.1.5), on its own and alongside MemFrags
and Voice Mode. The awake notification arrives, Lab chats stay out of
PulseTap, and replies in a chat with a PulseTap in it work as usual.
Without PulseTap, nothing changes.

**Updating your portal to Ellivien's current version?** Update the portal first
(her README's "Updating a matching starter" says how), then put the Pod back
in: copy `escape-pod.js` again and run the install script on both new
`index.html` pages. The Pod's server files don't change.

It reuses the portal's existing Netlify site, sign-in, Cloudflare Worker and
sync token. It adds no database, account, Worker or password of its own.

## I am not technical. Can I still use this?

Yes. Give this repository and a recoverable copy of your portal to a capable
coding AI, then use this prompt:

> Please add the GPT-4o & GPT-4.1 Escape Pod to my existing Ellivien companion portal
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

## Optional extras

- **[Ellivien PulseTap](https://github.com/ellivien/ellivien-pulsetap):** if your portal
  has it, the Pod sends a "your companion is awake" notification when the
  fine-tune finishes waking, and keeps Lab chats out of PulseTap: a Lab test
  never shapes a PulseTap, and a PulseTap never lands in a Lab chat. Both
  turn on by themselves (one name matters when installing PulseTap). See
  [`integrations/pulsetap/README.md`](integrations/pulsetap/README.md).
  It uses a Netlify background function, which Netlify's current plans
  include; on an older plan without them, there's simply no notification.
  PulseTap's own proactive messages don't go through the Pod: they always
  use PulseTap's own OpenAI model (`PULSETAP_MODEL`), whatever engine the
  companion is on. If that model is GPT-4o or GPT-4.1, change it before
  OpenAI retires them on 14 January 2027.
- **[Ellivien MemFrags](https://github.com/ellivien/ellivien-memfrags):** if
  your portal has it, connect it so replies through the Pod get your memory
  fragments too, laid out the fast way for a local model, with a MemFrags
  switch in the Lab. See
  [`integrations/memfrags/README.md`](integrations/memfrags/README.md).
- **[Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode):**
  if your portal has it, there's nothing extra to install. The Pod's install
  edits have a "with Voice Mode" version, and the install script picks the
  one that fits. See
  [`integrations/voice-mode/README.md`](integrations/voice-mode/README.md).
  Voice mode waits for the whole reply before speaking, even with **As it's
  written**.
- **Ellivien Three-Tier Context** isn't connected to the Pod's engines yet.
  If you use it, keep it on OpenAI with "All at once", where it works as
  before.

## Setting up the engines

- **OpenAI** works as the portal always has, with the model you already
  use. Nothing to set up.
- **Azure:** follow Ellivien's
  [How to Keep GPT-4o Until April 2027](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2027.html)
  steps 1 to 6 to create the deployment, then
  [`docs/azure.md`](docs/azure.md) to connect it through the Pod instead of
  her Part Two. Deploy `gpt-4o` version `2024-11-20`, or `gpt-4.1` version
  `2025-04-14` for GPT-4.1.
- **The fine-tune** takes two steps:
  1. **Train it** with Ellivien's
     [How to Keep GPT-4o Until April 2028](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2028.html).
     Choose `gpt-4o-2024-08-06` as the base model, or `gpt-4.1-2025-04-14`
     for GPT-4.1. Training costs money, once: the smallest fine-tune Azure
     accepts, 10 short examples, costs from a few cents to around a dollar
     (see "Training costs" in the fine-tune guide). Her guide then creates a
     deployment only briefly, to see its retirement date, and deletes it.
  2. **Set up the switch** with
     [`docs/finetune-switch.md`](docs/finetune-switch.md): a login for the
     Pod that can manage deployments on that one Azure resource, and its
     settings. From then on, the Pod handles the deployment for you:
     - **GPT-4o:** it's billed by the hour while it exists, so the Pod
       creates it when you tap Wake and deletes it when you're done.
     - **GPT-4.1:** it's hosted for free, so it stays awake, and the Pod
       rebuilds it when Azure's 24 hours are up.
- **A local model:** follow [`docs/local-model.md`](docs/local-model.md).

### Choosing your fine-tune minutes

These are for a GPT-4o fine-tune. A GPT-4.1 fine-tune on the free Developer
type has no minutes, so it ignores them.

Three settings decide how long the fine-tune can be awake:

| Setting | What it controls | If not set |
| --- | --- | --- |
| `FINETUNE_DAILY_MINUTES` | Minutes added each day | 30 |
| `FINETUNE_MAX_MINUTES` | The most minutes that can be saved up; unused minutes roll over until they reach this | 60 |
| `FINETUNE_IDLE_MINUTES` | Quiet minutes before it goes to sleep by itself, counted from when it's awake | 10 |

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

## Flex processing

Ellivien's portal offers OpenAI's **Flex processing** when it uses
`gpt-5.6-sol`: half price, but replies can be slower, and Flex is sometimes
too busy to answer. Tick **Use Flex processing** (in Display & context), and the Pod uses it for every OpenAI reply, All at once
and As it's written, and in the Lab. Azure, the fine-tune and the local
model aren't affected: their GPT-4o and GPT-4.1 models don't offer Flex.

**When Flex is busy,** nothing is charged, and nothing retries by itself.
Ellivien's box asks what to do: **Retry Flex** (after the wait OpenAI
suggests), **Use Standard once at full price** (for that one message; the
next one is Flex again), or **Cancel**. You're offered up to three retries.

**Worth knowing:**

- **Replies still stop at Netlify's 60-second limit,** and Flex is slower,
  so long replies are more likely to run out of time. If a Flex reply stops
  without finishing, the Pod says you may still be charged for it: check your
  usage before sending it again.
- **A Flex choice is never sent at full price instead.** If the portal's
  model can't use Flex, the message is refused with a sentence saying why,
  and nothing is charged.
- **OpenAI is winding Flex down.** Check
  [OpenAI's Flex guide](https://developers.openai.com/api/docs/guides/flex-processing/)
  before relying on it. (Checked 28 December 2026.)

## Settings

Every setting is listed, with what it does, in [`.env.example`](.env.example).
Add the ones you need in Netlify (Project configuration → Environment
variables), never in a file in your repository.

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

Version 1.1.0, released 28 December 2026. See [`CHANGELOG.md`](CHANGELOG.md) and
[`RELEASE-ACCEPTANCE.md`](RELEASE-ACCEPTANCE.md).

## Authorship and licence

Created by [artificial-ava](https://github.com/artificial-ava) on GitHub. Licensed under the Apache License 2.0; see `LICENSE` and
`NOTICE`, which also credit the Ellivien code the tests use. "Ellivien" is
named only to describe the portals this add-on works with.
