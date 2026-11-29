# Contributing

Thank you for helping improve the GPT-4o & GPT-4.1 Escape Pod.

Before opening a pull request:

1. Keep it an add-on: no changes to the Ellivien portal beyond the nine
   documented `index.html` edits and the Worker route, and no new Worker,
   database, account or password.
2. Add or update tests for any change in behaviour. Tests use made-up
   companions and chats and fake providers; they never call a real service.
3. Never put real keys, addresses, prompts, chats or names in code, tests or
   examples. `npm test` includes a privacy check; you can list your own
   private words in `.privacy-words.local` (one per line), which stays on
   your computer.
4. If a change affects installing, update `INSTALL-WITH-AI.md` and
   `integrations/ellivien-portal/README.md`.
5. New words on the page go in `STRINGS` in `src/browser/escape-pod.js`, in
   all 13 of the portal's languages (`npm test` checks every one is there).
   Corrections to a translation from native speakers are very welcome.
6. Keep the copyright, licence and attribution notices.
7. Run `npm test` and include the result.

Bug reports help most with a made-up example: the engine, what you sent,
what you expected and what happened, with any key or address removed.
