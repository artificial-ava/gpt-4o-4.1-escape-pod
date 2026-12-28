# Test fixture from Ellivien PulseTap

`pulsetap-common.cjs` is copied unchanged from
[Ellivien PulseTap](https://github.com/ellivien/ellivien-pulsetap) at commit `dedf85a`, so
the Escape Pod's tests run its optional "awake" notification through PulseTap's
real code: its subscription list, its sender and its removal of expired
subscriptions. The tests swap in a fake `web-push` (nothing is sent) and use
PulseTap's own local store.

Copyright 2026 Ellivien. Licensed under the Apache License, Version 2.0.
It is used here only by the tests and is not part of what the Pod installs.
