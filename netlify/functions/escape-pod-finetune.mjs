// netlify/functions/escape-pod-finetune.mjs
// GPT-4o & GPT-4.1 Escape Pod: wake, sleep and status for the Azure fine-tune.
// The work is in _escape-pod/finetune-handler.cjs.
import { createRequire } from 'node:module';

// The shared Escape Pod modules are CommonJS, like the portal's functions.
const require = createRequire(import.meta.url);
const { handleFinetune } = require('./_escape-pod/finetune-handler.cjs');

export default (req) => handleFinetune(req);
