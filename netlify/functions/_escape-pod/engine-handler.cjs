'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the engine setting route (escape-pod-engine.mjs).
 *
 * GET  → which engine is chosen, where that choice came from, whether it can
 *        be switched from Settings, and which engines are set up (with the
 *        names of any missing settings), and whether MemFrags is connected
 *        (hooks.cjs says so; the Lab shows its MemFrags switch only then).
 *        Never a key.
 * POST { engine } → saves a new choice (Password + KV portal only).
 */

const engines = require('./engines.cjs');
const { readEngineSetting, writeEngineSetting } = require('./engine-setting.cjs');
const { isAuthorized } = require('./auth.cjs');
const defaultHooks = require('./hooks.cjs');

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
  });
}

function statusBody(setting, env, hooks = defaultHooks) {
  const { engine: _settingDefault, ...available } = engines.publicStatus(env);
  return {
    engine: setting.engine,
    source: setting.source,
    updatedAt: setting.updatedAt || null,
    canSwitch: setting.canSwitch === true,
    warning: setting.warning || '',
    ...(setting.warningCode ? { warningCode: setting.warningCode } : {}),
    engines: available,
    memfrags: Boolean(hooks && hooks.memfrags === true)
  };
}

async function handleEngine(req, options = {}) {
  const env = options.env || process.env;
  if (!isAuthorized(req, env)) {
    return json(401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
  }
  try {
    if (req.method === 'GET') {
      return json(200, statusBody(await readEngineSetting(env, options), env, options.hooks));
    }
    if (req.method === 'POST') {
      let payload;
      try {
        payload = JSON.parse((await req.text()) || '{}');
      } catch {
        return json(400, { error: 'The request was not valid JSON', errorCode: 'invalid_json' });
      }
      const saved = await writeEngineSetting(payload.engine, env, options);
      return json(200, statusBody(saved, env, options.hooks));
    }
    return json(405, { error: 'Method not allowed' });
  } catch (error) {
    if (error instanceof engines.EngineError) return json(error.statusCode, engines.errorBody(error));
    console.error('[escape-pod] engine setting failed:', error.message);
    return json(500, { error: 'Could not reach the engine setting', errorCode: 'engine_setting_error' });
  }
}

module.exports = { handleEngine };
