# Test fixture from the Ellivien OpenAI Companion Portal

`openai-model-config.js` is copied unchanged from the
[Ellivien OpenAI Companion Portal](https://github.com/ellivien/ellivien-openai-portal)
at release v0.1.5 (commit `bf323af`), so the Escape
Pod's tests build OpenAI requests with the portal's real request builder.
`openai-model-config-before-flex.js` is the same file at commit `7f8eeb1`
(unchanged in release v0.1.3), so the tests also check that an older portal
never gets a Flex request.

Copyright 2026 Ellivien. Licensed under the Apache License, Version 2.0.
It is used here only by the tests and is not part of what the Pod installs.

`send-message-basic.js.txt` and `send-message-password-kv.js.txt` are the
`sendMessage()` function copied unchanged from the same commit's `index.html`
and `Password + KV Sync - Activate Later/index.html`, and
`thread-functions-basic.js.txt` and `thread-functions-password-kv.js.txt` are
her `renderMessages()`, `renderThreadList()` and `createNewThread()` from the
same two files, so the tests apply the Pod's index.html edits to her real
code.

`send-message-flex-basic.js.txt` and `send-message-flex-password-kv.js.txt`
are her `sendMessage()` copied unchanged from both files at commit `048f8cb`
(v0.1.4, her Flex update), and unchanged in v0.1.5. Her thread functions are
unchanged there.

`send-portal-turn-voice-mode.js.txt` is `sendPortalTurn()` and
`sendMessage()` copied unchanged from a Password + KV Sync portal with
[Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode)
(commit `849694d`) installed the usual way, so the tests apply the "with
Voice Mode" edits to real Voice Mode code.

`voice-mode-current-basic.js.txt` and `voice-mode-current-password-kv.js.txt`
come from a test portal at release v0.1.5 (both pages) with
[Ellivien Voice Mode](https://github.com/ellivien/ellivien-voice-mode) (commit `618e45c`) wired
in by a coding AI: everything from `let activeTurnSignal` to the end of the
`EllivienPortalVoiceHost` bridge (her `chooseFlexRetry()`, `requestReply()`
and `sendMessage()`, and the wiring's `replyFailureNotice()`,
`sendPortalTurn()` and bridge), unchanged. The tests apply the "current
portal with Voice Mode" edits to it and run the result.
