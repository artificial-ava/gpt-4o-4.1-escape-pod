'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the "Check the local model" route
 * (escape-pod-local-check.mjs). GET → { ok, steps: [{ name, state, detail }],
 * models? }, state being ok, fail, wait or unknown. Signed-in only on
 * Password + KV portals, like the Pod's other routes.
 */

const { checkLocalModel } = require('./local-check.cjs');
const { isAuthorized } = require('./auth.cjs');

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
  });
}

async function handleLocalCheck(req, options = {}) {
  const env = options.env || process.env;
  if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
  if (!isAuthorized(req, env)) return json(401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
  try {
    return json(200, await checkLocalModel({ env, fetcher: options.fetcher, timeoutMs: options.timeoutMs }));
  } catch (error) {
    console.error('[escape-pod] local check failed:', error.message);
    return json(500, { error: "Couldn't check the local model.", errorCode: 'local_check_failed' });
  }
}

module.exports = { handleLocalCheck };
