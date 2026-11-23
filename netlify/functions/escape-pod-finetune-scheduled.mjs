// netlify/functions/escape-pod-finetune-scheduled.mjs
// GPT-4o Escape Pod: every minute, puts the Azure fine-tune to sleep after
// its quiet minutes or when its minutes run out, and every 15 minutes while
// it's asleep deletes any fine-tune deployment the Pod doesn't know about.
// It never wakes anything. Netlify runs scheduled functions on the
// published site only, not on preview deploys.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runScheduledCheck } = require('./_escape-pod/finetune-handler.cjs');

export default () => runScheduledCheck();

// Netlify Scheduled Function: every minute.
export const config = { schedule: '* * * * *' };
