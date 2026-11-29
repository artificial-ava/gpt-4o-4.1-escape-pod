'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the fine-tune switch route (escape-pod-finetune.mjs).
 *
 * GET  → status: asleep / waking / awake, minutes, and when it sleeps.
 *        ?visible=1 also notes that the portal is open and visible.
 * POST { action: "wake" | "sleep" } → wakes or puts it to sleep.
 * Signed-in only, and Password + KV portals only.
 */

const control = require('./finetune-control.cjs');
const { startWatcher } = require('./finetune-watch.cjs');
const { isAuthorized } = require('./auth.cjs');

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
  });
}

async function handleFinetune(req, options = {}) {
  const env = options.env || process.env;
  if (!isAuthorized(req, env)) {
    return json(401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
  }
  const deps = { ...options, env };
  try {
    if (req.method === 'GET') {
      const visible = new URL(req.url).searchParams.get('visible') === '1';
      return json(200, await control.getStatus({ ...deps, visible }));
    }
    if (req.method === 'POST') {
      let payload;
      try {
        payload = JSON.parse((await req.text()) || '{}');
      } catch {
        return json(400, { error: 'The request was not valid JSON', errorCode: 'invalid_json' });
      }
      if (payload.action === 'wake') {
        const status = await control.wake(deps);
        // With PulseTap installed: a notification when it's ready.
        if (status.state === 'waking') await startWatcher(req, deps);
        return json(200, status);
      }
      if (payload.action === 'sleep') return json(200, await control.sleep('manual', deps));
      return json(400, { error: 'The action must be "wake" or "sleep"', errorCode: 'unknown_action' });
    }
    return json(405, { error: 'Method not allowed' });
  } catch (error) {
    if (error instanceof control.FinetuneControlError) {
      return json(error.statusCode, { error: error.message, errorCode: error.code, ...(error.params ? { params: error.params } : {}) });
    }
    console.error('[escape-pod] fine-tune switch failed:', error.message);
    return json(502, {
      error: "The fine-tune switch couldn't reach its saved state. Try again in a moment.",
      errorCode: 'finetune_switch_error'
    });
  }
}

// The scheduled check (escape-pod-finetune-scheduled.mjs). It only ever puts
// the fine-tune to sleep or deletes a forgotten deployment; it never wakes.
async function runScheduledCheck(options = {}) {
  try {
    const result = await control.tick(options);
    if (result.action !== 'none' && result.action !== 'not-configured') {
      console.log('[escape-pod] fine-tune check:', JSON.stringify(result));
    }
    return json(200, result);
  } catch (error) {
    console.error('[escape-pod] fine-tune check failed:', error.message);
    return json(500, { error: 'Fine-tune check failed' });
  }
}

module.exports = { handleFinetune, runScheduledCheck };
