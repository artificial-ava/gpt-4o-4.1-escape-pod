// netlify/functions/escape-pod-local-warmup.mjs
// GPT-4o & GPT-4.1 Escape Pod: warm-ups for the local model. The page sends the chat so
// far right after each reply and when a chat opens, so the model has already
// read it when the next message arrives.
// The work is in _escape-pod/warmup-handler.cjs.
import { createRequire } from 'node:module';

// The shared Escape Pod modules are CommonJS, like the portal's functions.
const require = createRequire(import.meta.url);
const { handleWarmup } = require('./_escape-pod/warmup-handler.cjs');

export default (req) => handleWarmup(req);
