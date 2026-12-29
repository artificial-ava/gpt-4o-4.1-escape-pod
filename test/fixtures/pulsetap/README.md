# Test fixture from Ellivien PulseTap

`pulsetap-common.cjs` is copied unchanged from
[Ellivien PulseTap](https://github.com/ellivien/ellivien-pulsetap) at commit `dedf85a`, so
the Escape Pod's tests run its optional "awake" notification through PulseTap's
real code: its subscription list, its sender and its removal of expired
subscriptions. The tests swap in a fake `web-push` (nothing is sent) and use
PulseTap's own local store.

Copyright 2026 Ellivien. Licensed under the Apache License, Version 2.0.
It is used here only by the tests and is not part of what the Pod installs.

A portal's own copy may differ in its sign-in check (for example, adapted to
accept the portal's `companion-portal` sign-in instead of PulseTap's
`ellivien-portal` one). That's expected: the Pod never uses the sign-in
check, only its store and the parts named above.
