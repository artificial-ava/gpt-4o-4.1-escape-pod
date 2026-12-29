// netlify/functions/escape-pod-finetune-watch-background.mjs
// GPT-4o & GPT-4.1 Escape Pod: the optional "awake" notification for the fine-tune.
// Copied with the Pod's other functions; it does nothing unless the portal
// has Ellivien's PulseTap (integrations/pulsetap/README.md). After a wake,
// it waits (up to 12 minutes) until the fine-tune answers, then sends a
// notification through PulseTap unless the portal is open and visible.
// The "-background" ending makes it a Netlify Background Function (up to 15
// minutes). It answers like PulseTap's own functions (a `handler`, not a
// default export), so PulseTap's store opens the same way. The work is in
// _escape-pod/finetune-watch.cjs.
//
// It's an .mjs file so that Netlify packages it with a bundler that follows
// the Pod's link to PulseTap's file, whether or not PulseTap is installed.
// (Netlify's default packager for .js files leaves PulseTap out, and fails
// the deploy if the link is written plainly and PulseTap isn't there.)
import watch from './_escape-pod/finetune-watch.cjs';

export const handler = async (event) => watch.runWatch(event);
