// netlify/functions/escape-pod-stream.mjs
// GPT-4o & GPT-4.1 Escape Pod: streams a reply from OpenAI, Azure, the Azure fine-tune
// or a local model. OpenAI replies shown all at once keep using the portal's
// own openai-proxy.
// The work is in _escape-pod/stream-handler.cjs.
import { createRequire } from 'node:module';

// The shared Escape Pod modules are CommonJS, like the portal's functions.
const require = createRequire(import.meta.url);
const { handleStream } = require('./_escape-pod/stream-handler.cjs');

export default (req) => handleStream(req);
