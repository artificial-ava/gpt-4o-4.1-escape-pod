// netlify/functions/escape-pod-finetune-watch-background.js
// GPT-4o & GPT-4.1 Escape Pod: the optional "awake" notification for the fine-tune.
// Copied with the Pod's other functions; it does nothing unless the portal
// has Ellivien's PulseTap (integrations/pulsetap/README.md). After a wake,
// it waits (up to 12 minutes) until the fine-tune answers, then sends a
// notification through PulseTap unless the portal is open and visible.
// The "-background" ending makes it a Netlify Background Function (up to 15
// minutes). It's written like PulseTap's own functions (exports.handler), so
// PulseTap's store opens the same way. The work is in
// _escape-pod/finetune-watch.cjs.
const { runWatch } = require('./_escape-pod/finetune-watch.cjs');

exports.handler = async (event) => runWatch(event);
