# Running a local model with the Escape Pod

This is one worked setup, tested on a Mac mini (M4 Pro, 64 GB), with three
free programs:

- **llama.cpp** runs the model on your computer.
- **Tailscale Funnel** gives your computer a web address, so your portal on
  Netlify can reach it.
- **Caddy** makes sure only your portal can use your model. Once your
  computer has a web address, anyone who found it could try to use your
  model. So your portal sends a secret key, like a password, with every
  message, and Caddy blocks any message that doesn't have it.

Other combinations can work (any OpenAI-compatible server, any tunnel), but
this is the one the Pod's speed features were measured on.

```text
your portal (Netlify) ──► Tailscale Funnel ──► Caddy (blocks others) ──► llama.cpp
                          https://…ts.net      127.0.0.1:8080            127.0.0.1:11434
```

Nothing on your computer can be reached from the internet except through
Tailscale Funnel, and Caddy turns away anything without your key.

## Before you start: Terminal

**Terminal** is the app for typing commands to your computer. On a Mac, open
it from Applications → Utilities → **Terminal** (or search for "Terminal"
with Spotlight, ⌘ Space).

You'll use it a lot for this. llama.cpp has no app to click: you start it,
and choose which model it runs, by running a command in Terminal, every time
you start the model or switch to another one. Caddy and the tunnel are
started the same way.

You don't have to learn or memorize any commands. Every one you need is in a
grey box in this guide (or comes from your coding AI as you work together):
copy it, paste it into Terminal, change anything the guide says to change,
and press Return.

These steps use Terminal:

- **Installing Homebrew, llama.cpp and Caddy**, and updating them later
  (step 1).
- **Making the key** for Caddy, and **starting Caddy** (step 2).
- **Opening the tunnel** with Tailscale Funnel (step 3; only once).
- **Starting the model** with llama.cpp (step 5), and again each time you
  start it or try another model.

Everything else is done in ordinary apps: saving the `Caddyfile` in a text
editor, finding models in a web browser, and adding settings in Netlify.

Caddy and llama.cpp keep running in the Terminal window you start them in,
so give each its own window (⌘ N for a new one) and leave both open while
you want to chat. Closing the window, or pressing Control-C in it, stops it.
The tunnel keeps running on its own.

## What makes it fast

Before replying, a model **reads** everything it's sent (the prompt, the chat
so far, any notes), then **writes** the reply. Reading decides how soon the
first word appears. A local model can skip re-reading the start of a request
that matches what it read last time, up to the first thing that changed, so
the Pod is built to keep the start of every request the same:

- **The parts that change go next to the newest message.** Ellivien's portal
  ends the companion prompt with the current time, to the minute. With the
  local model, the Pod moves that sentence (and any other note that changes
  from message to message) down to your newest message, so the prompt and the
  chat before it stay identical.
- **Older messages drop off a chunk at a time.** A normal window drops the
  oldest message every time you send one, which changes the start of the chat
  every message. With the local model, the Pod keeps at least 5 of your
  messages (and 5 replies) and lets the chat grow, then drops 7 of your
  messages at once. Between drops, the whole chat is reused. Both numbers can
  be changed in Settings.
- **Warm-ups.** Right after each reply, and when you open a chat, the Pod
  sends the model the chat so far and asks for a single word. The model reads
  it while you read and type, so when you send, only your new words are left.
  When your next message will make older messages drop, the warm-up already
  has them dropped, so that re-read happens in the background too.
- **Memory fragments become part of the chat** (only with MemFrags
  connected). Instead of going at the end with the notes that change, each
  fragment is attached to the message that triggered it, so it's read once
  and reused like the rest of the chat.

## 1. Install llama.cpp, Caddy and Tailscale

**Homebrew** is a free tool that installs programs like llama.cpp and Caddy
with one command, and makes them easy to update. If you don't have it yet,
install it first by pasting this into Terminal (it's Homebrew's own install
command, from its website, [brew.sh](https://brew.sh)). It asks for your
Mac's password partway through; type it and press Return (nothing shows as
you type). Then follow what it says:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

When it finishes, it shows a **Next steps** section with a line or two to
copy and run, so Terminal can find it. Do those, then close Terminal and open
it again.

Then install **llama.cpp** (which runs the model) and **Caddy** (which makes
sure only your portal can use it):

```bash
brew install llama.cpp caddy
```

Last, install **Tailscale**, which gives your computer a web address your
portal can reach. From [tailscale.com/download](https://tailscale.com/download),
choose the Mac **standalone download** (not the App Store one), install it,
open it, sign in or make a free account, and approve the prompts macOS shows.

New models sometimes need a newer llama.cpp. To update it (and Caddy) later:

```bash
brew upgrade llama.cpp caddy
```

## 2. Set up Caddy, so only your portal can use your model

Caddy needs a small settings file named `Caddyfile`. To make it:

1. Open **TextEdit** (Applications → TextEdit) and start a new document.
2. Choose **Format → Make Plain Text**.
3. Copy everything in the box below and paste it in.
4. Choose **File → Save**. Name it `Caddyfile` (no ending), save it in your home
   folder (the folder with your name; pressing ⌘ Shift H in the Save window
   jumps there), and if
   there's a box saying **If no extension is provided, use ".txt"**, untick
   it. Save.

```caddyfile
:8080 {
	bind 127.0.0.1
	@allowed header Authorization "Bearer {$LOCAL_MODEL_API_KEY}"
	handle @allowed {
		reverse_proxy 127.0.0.1:11434 {
			flush_interval -1
		}
	}
	respond "Unauthorized" 401
}
```

Make a long random key. In Terminal, run:

```bash
openssl rand -hex 32
```

It prints 64 random letters and numbers: that's your key. Keep it somewhere
safe, such as a password manager.

Then start Caddy. Open a new Terminal window (it starts in your home folder,
where the `Caddyfile` is), paste this, replace `your-long-random-key` with
your key (keep the quote marks around it), and press Return:

```bash
LOCAL_MODEL_API_KEY='your-long-random-key' caddy run
```

Leave this window open: Caddy runs for as long as it is.

**Now give your portal the same key**, so it sends it with every message. In
Netlify, open your portal's site, go to **Project configuration → Environment
variables**, choose **Add a variable**, and add:

```text
LOCAL_MODEL_API_KEY=your-long-random-key
```

(the name `LOCAL_MODEL_API_KEY`, and your key as the value). You'll add three
more settings the same way in steps 3 and 5.

What the `Caddyfile` does, in plain words:

- **Programs on a computer are reached through numbered "ports"**, a bit like
  numbered doors. llama.cpp waits at port 11434, and Caddy at port 8080.
  Tailscale (step 3) sends your portal's messages to port 8080, so every
  message goes through Caddy first.
- **`bind 127.0.0.1`** means only programs on this computer can reach
  Caddy directly; messages from outside have to come through Tailscale.
- **Messages with your key** are passed on to llama.cpp. **Anything else**
  gets "Unauthorized" and goes no further.
- **`flush_interval -1`** makes Caddy pass each word on the moment the model
  writes it, instead of holding words back and sending them in bunches, so
  "As it's written" replies appear smoothly.
- **The key isn't written in the file.** `{$LOCAL_MODEL_API_KEY}` tells
  Caddy to use the key you give it when you start it, so the file is safe
  to share or copy.

## 3. Open the tunnel with Tailscale Funnel

**First, two settings.** Open Tailscale's admin page,
[login.tailscale.com/admin](https://login.tailscale.com/admin), go to
**DNS**, and make sure **MagicDNS** and **HTTPS Certificates** are both
turned on.

**Then, in Terminal, run:**

```bash
tailscale funnel --bg 8080
```

- If Terminal says `command not found: tailscale`, the Mac app hasn't added
  its Terminal command yet. Click the Tailscale icon in the menu bar, open
  **Settings**, choose **Install CLI** (it may be called Command Line
  Integration), enter your Mac's password if asked, open a new Terminal
  window, and run the command again.
- The first time, it may show a link asking you to allow Funnel. Open it,
  approve, and run the same command again.

It prints your computer's web address, something like
`https://<your-computer>.<your-tailnet>.ts.net`. Add it to Netlify the same
way as the key, with `/v1` on the end:

```text
LOCAL_MODEL_URL=https://<your-computer>.<your-tailnet>.ts.net/v1
```

`8080` is Caddy's port, so everything that arrives at that address goes to
Caddy first. `--bg` keeps the tunnel running in the background, even after a
restart, so this is a one-time step. To check it later, run
`tailscale funnel status`; to turn it off, `tailscale funnel reset`.

You'll never open this address yourself. You keep using your portal as
usual, and your portal uses this address behind the scenes to reach your
computer.

## 4. Choose models that fit your computer

Every computer is different, so start by finding a few models that fit
yours, then try them in the Lab.

**What has to fit.** The whole model file has to fit in the memory the
computer's graphics side can use, with room left for the chat itself (which
grows with `-c`) and for everything else the computer is doing.

- **On a Mac with Apple silicon,** memory is shared, but macOS lets the
  graphics side use only part of it: about three-quarters by default (around
  48 GB on a 64 GB Mac). llama.cpp prints that budget when it starts, as
  `recommendedMaxWorkingSetSize`.
- **On a PC with a graphics card,** it's the card's own memory (VRAM).

**Use the Q4 file.** Each model comes in several GGUF files of different
sizes (`Q8_0`, `Q4_K_M`, `Q3_K_M` and so on). Keep it simple: use the
`Q4_K_M` file (or `UD-Q4_K_M` from unsloth), which keeps nearly all the
quality at about a quarter of the original size. If a model's Q4 file doesn't
fit, choose a smaller model rather than a smaller file.

A name like `26B-A4B` means a mixture-of-experts model: 26 billion weights in
all, about 4 billion used for each word. These read and write much faster
than an ordinary model of the same size, but the whole file still has to fit.

**Find out what your computer has.** You'll need its chip and memory for
the next two parts:

- **On a Mac:** Apple menu () → **About This Mac**. It shows the **Chip**
  (for example Apple M4 Pro) and the **Memory** (for example 64 GB).
- **On a Windows PC:** Settings → System → **About** shows the processor and
  **Installed RAM**. For the graphics card and its own memory, open Task
  Manager → **Performance** → **GPU**, and look at **Dedicated GPU memory**.

**Get a shortlist from an AI.** Thousands of models will fit, and new ones
come out every few weeks, so the quickest way to a good shortlist is to ask
an AI assistant that can search the web. Fill in the brackets and paste:

> I want to run my AI companion on a local model with llama.cpp, on a
> [computer, for example "Mac mini with an M4 Pro chip"] with [N] GB of
> memory. Search the web for the best open models available right now for
> warm, natural, consistent conversation and character (not coding or
> agents). Give me three to five to test. For each one:
>
> - why it suits a companion;
> - its Hugging Face GGUF repository with a `Q4_K_M` file, and whether that
>   file fits my memory with room for long chats;
> - whether it's a mixture-of-experts model (they're faster);
> - its maker's recommended settings (temperature, top-p, top-k and so on);
>   and
> - whether it "thinks" before replying, and the llama.cpp setting that
>   switches thinking off.
>
> Only include models whose Q4 GGUF file runs in llama.cpp and fits, and say
> if anything you're unsure of needs checking.

**Check that each one fits.** Hugging Face, where the models are shared, can
confirm it before you download anything:

1. **Make a free account** at [huggingface.co](https://huggingface.co) (Sign
   Up, top right).
2. **Add your computer** under Settings → Hardware
   ([huggingface.co/settings/hardware](https://huggingface.co/settings/hardware)):
   pick the type (Apple Silicon, GPU or CPU), the maker and model (for
   example Apple M4 Pro), and how much memory it has. It's shown on your
   public profile unless you turn off **Publicly Visible**.
3. **Open each suggested model's page.** Its **Hardware compatibility**
   panel says whether the Q4 file will run on your computer. **Use this
   model** → **llama.cpp** shows the `llama-server -hf …` line for it; that's
   the part to put in step 5's command, with the recommended settings.

**Once step 6 works, try two or three** in the Lab with speed test mode on (see
[Measuring](#measuring)), with the same messages each time. The first word
depends mostly on how fast a model reads, so a smaller or mixture-of-experts
model often feels quicker than a bigger one, even when the bigger one fits.

## 5. Run a model with llama.cpp

Every model runs with the same base command; only a few parts change from
model to model.

### The base command (the same for every model)

```bash
llama-server --host 127.0.0.1 --port 11434 -c 65536 --jinja -ngl 99 -np 1 \
  -fa on -b 4096 -ub 512 --cache-ram 20480 --dry-multiplier 0.8
```

What the important parts do:

| Flag | Why |
| --- | --- |
| `--host 127.0.0.1` | Only reachable from the computer itself. Caddy and the tunnel are the only way in. |
| `-np 1` | One request at a time, so a warm-up and the message after it share the same saved reading. **Warm-ups depend on this.** |
| `--cache-ram 20480` | Keeps up to 20 GB of past reading saved, so switching between chats doesn't start from scratch. Lower it on a computer with less memory. |
| `-ub 512` | Reads in smaller pieces, so when the Pod hangs up (you switched chats, or a reply ran out of time) the model notices within a couple of seconds. |
| `-fa on` | Flash attention. |
| `-c 65536` | Room for long chats. On a computer with less memory, a smaller number (for example `32768`) leaves more room for the model. |
| `--dry-multiplier 0.8` | DRY ("Don't Repeat Yourself") discourages the model from continuing a sequence it has already written, without affecting ordinary word reuse. Without it, a model can get stuck repeating itself until the reply runs out of room, and since those replies stay in the chat, they can pull it back into the loop. |

### The parts you add for your model

| Part | What it is | Where to find it |
| --- | --- | --- |
| `-hf repo:file` | The model file to download and run. | The model's Hugging Face page: **Use this model** → **llama.cpp**. |
| `--alias …` | The name the Pod asks for. Anything you like. | Set `LOCAL_MODEL_NAME` in Netlify to the same. |
| Sampling settings (`--top-p`, `--top-k`, sometimes `--min-p`, `--presence-penalty` or `--repeat-penalty`) | How the model picks its words. | The model maker's recommended settings, on the model's Hugging Face page (unsloth's pages usually list them). The step 4 prompt asks for them too. |
| The thinking switch | Some models "think" silently before every reply, sometimes for a minute. Switch it off. | It differs by model: `--reasoning-budget 0` (Gemma), `--reasoning off` (Qwen), or `--chat-template-kwargs '{"enable_thinking":false}'` (some others). The model page says which; the step 4 prompt asks too. |

The temperature isn't part of the command: the Pod sends it with every
message, from `LOCAL_MODEL_TEMPERATURE` in Netlify.

### A worked example

Gemma 4 26B-A4B, the model this setup was tested with on a 64 GB Mac:

```bash
llama-server -hf unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_M --alias gemma-4-26b-a4b-it \
  --host 127.0.0.1 --port 11434 -c 65536 --jinja -ngl 99 -np 1 -fa on -b 4096 -ub 512 \
  --cache-ram 20480 --top-p 0.95 --top-k 64 --reasoning-budget 0 --dry-multiplier 0.8
```

### Tell your portal which model it is

Add two more settings in Netlify: the name you gave the model with
`--alias`, and the model's recommended temperature. For the example above:

```text
LOCAL_MODEL_NAME=gemma-4-26b-a4b-it
LOCAL_MODEL_TEMPERATURE=1.0
```

When you switch to another model, change these two as well.

### If a model won't start, or keeps thinking

- **It won't start:** read the error at the end of llama.cpp's output and
  check the model's Hugging Face page. A few models need something extra,
  such as `-fa auto` instead of `-fa on`, or their own chat template file
  (`--chat-template-file`). Very new models can also need a newer llama.cpp: run
  `brew upgrade llama.cpp` and try again.
- **It keeps thinking:** in the Lab's speed test, a long wait before the
  first word, and a "wrote" count far bigger than the reply, mean it's still
  thinking. Check the model page for its own switch. Some models can only
  turn thinking down, not off; those are slower, so try another.

## 6. Test it

Your portal now has all four settings from steps 2, 3 and 5. In Netlify,
**redeploy** your portal (Deploys → Trigger deploy) so its functions pick
them up. Netlify only uses new settings after a deploy.

**Test it**, with Caddy and llama.cpp running:

1. **From outside your home.** On your phone, turn Wi-Fi off (so it's on
   mobile data, outside your home network, like Netlify), and open your
   address with `/v1/models` on the end. You should see **Unauthorized**.
   That's the good result: it proves the address works from the internet,
   and that anyone without your key is turned away. (A browser can't send
   the key, so it will always show this.) If the page doesn't load at all,
   the tunnel isn't working: check step 3.
2. **From your portal.** Open the portal's Settings, go to the Lab, and use
   **Check the local model**. It tests the address, the key and the model
   from Netlify itself, and says which part failed, if any.

If the check says the key was refused, compare the key in Netlify with the
one you started Caddy with: no spaces before or after it, and nothing
missing. Copying through Notes or a chat app can also turn straight quote
marks `'` into curly ones `‘ ’` in the Caddy command; type them yourself in
Terminal if so.

## Keeping it available

- The computer has to be on and awake for the local engine to answer. If it's
  asleep, the Pod says the local model isn't answering instead of trying
  another engine.
- llama.cpp and Caddy have to be running. Tailscale Funnel with `--bg`
  starts again by itself.
- The first message after starting the model reads the whole chat once;
  after that, warm-ups keep it quick.

## Measuring

In the Lab, turn on **Speed test mode**. Every reply shows how long until the
first word and until the end, and with llama.cpp, its own numbers: how many
tokens it read new and how many it reused ("cached"), and how fast it wrote.
A message marked **↻** made older messages drop off; with warm-ups working,
it should start about as fast as the others. **Export this chat's speed
tests** saves the results as Markdown, with the setup each reply used and the
Pod's version, so you can compare runs.

Run the same messages each time and change one thing per run. The trip
through Netlify and the tunnel varies a little from run to run.

## What didn't help on the tested Mac

None of these changed how fast the model read or wrote:

- an 8-bit conversation cache (`-ctk q8_0 -ctv q8_0`), which halves its
  memory but not its speed;
- a bigger reading piece (`-ub 2048`): same speed, and slower to notice a
  hang-up;
- High Power Mode, or a newer llama.cpp release;
- MLX instead of llama.cpp (a tie);
- a Cloudflare quick tunnel instead of Tailscale Funnel (the same trip time);
- speculative decoding with a small helper model, which made writing much
  slower.

`--cache-reuse` is switched off by llama.cpp when a model that takes photos is
loaded.

What's left after all of this is down to the model: how fast it reads decides
the first word on long requests, and how fast it writes decides when the reply
finishes.
