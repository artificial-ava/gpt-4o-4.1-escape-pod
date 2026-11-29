// netlify/functions/escape-pod-finetune-scheduled.mjs
// GPT-4o & GPT-4.1 Escape Pod: every minute, puts the Azure fine-tune to
// sleep after its quiet minutes or when its minutes run out, and every 15
// minutes while it's asleep deletes any fine-tune deployment the Pod doesn't
// know about. It never wakes anything, except that a GPT-4.1 fine-tune on
// Azure's free Developer type, while awake, is rebuilt when Azure removes it
// after 24 hours, and refreshed during a quiet spell once it's 20 hours old.
// Netlify runs scheduled functions on the published site only, not on
// preview deploys.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runScheduledCheck } = require('./_escape-pod/finetune-handler.cjs');

export default () => runScheduledCheck();

// Netlify Scheduled Function: every minute.
export const config = { schedule: '* * * * *' };
