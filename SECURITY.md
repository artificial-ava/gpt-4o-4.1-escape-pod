# Security policy

Don't post keys, passwords, prompts, chats or addresses (a Worker URL, a
tunnel address) in a public issue.

## What the Pod protects

- **Keys stay on the server.** OpenAI, Azure, the fine-tune switch's Azure
  sign-in and the local model's key are read from Netlify's settings by the
  Pod's functions only. The page never sees them, and no answer from the Pod
  contains one.
- **The Password + KV Sync version:** every Pod function the page calls
  checks the portal's own sign-in, the same way the portal's functions do. Switching engines,
  waking or sleeping the fine-tune, the Lab's engine choice, checking and
  warming up the local model, and reading the Pod's saved state all need it.
- **The basic version** has no sign-in, like the basic portal itself: anyone
  who knows the site's address can use its chat functions. Engine switching
  in Settings and the fine-tune switch are not available there.
- **The saved state** (the chosen engine, the fine-tune's timer) lives in the
  portal's existing Cloudflare KV namespace, behind the Worker's existing
  sync-token check, and is reached only from the Pod's functions.
- **The fine-tune's notification watcher** is started with a two-minute pass
  signed with the portal's sign-in secret, scoped so it can't be used to sign
  in.

## What you set up

- **The fine-tune switch's Azure sign-in:** give the app registration only
  what it needs, permission to manage deployments on the fine-tune's own
  Azure OpenAI resource (for example the "Cognitive Services Contributor"
  role on that one resource), not on the whole subscription. Keep its client
  secret only in Netlify, and give it an expiry date you'll remember.
- **The local model:** keep the model server listening on `127.0.0.1` only,
  and let a proxy that checks a long random key (Caddy in
  `docs/local-model.md`) be the only way in. The tunnel's address is public;
  the key is what keeps it yours.

## Where messages go

Messages go only to the engine chosen: OpenAI, your Azure resource, your
fine-tune, or your own computer through your tunnel. With MemFrags
connected, matched fragments go to that engine too. The Pod adds no
analytics, cookies or tracking, and its logs record errors and the
fine-tune switch's actions, never messages.

## Reporting a problem

Use GitHub's private vulnerability reporting for this repository when it's
available. Otherwise, open an issue with only a made-up example and ask for
a private contact.
