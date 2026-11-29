'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — which engine the companion's replies use.
 *
 *   - Password + KV portal: the choice made in Settings, saved in the
 *     portal's Cloudflare store so every device follows it. Until something
 *     is saved, ESCAPE_POD_ENGINE (or OpenAI) is the starting choice.
 *   - Basic portal (no password): ESCAPE_POD_ENGINE only. Switching from the
 *     browser is refused, because anyone with the link could otherwise switch
 *     engines or reach a paid one.
 *
 * Never switches engine on its own. If the store can't be read for a moment,
 * the last choice this function knew is used (with a warning), and failing
 * that the Netlify setting.
 */

const engines = require('./engines.cjs');
const store = require('./state-store.cjs');
const { passwordProtected } = require('./auth.cjs');

let lastKnown = null;

function canSwitch(env) {
  return passwordProtected(env) && store.storeConfig(env).configured;
}

async function readEngineSetting(env = process.env, deps = {}) {
  const fallback = engines.configuredEngine(env);
  if (!passwordProtected(env)) return { engine: fallback, source: 'setting', canSwitch: false };
  if (!store.storeConfig(env).configured) {
    return {
      engine: fallback,
      source: 'setting',
      canSwitch: false,
      warning: 'CLOUDFLARE_SYNC_WORKER_URL and CLOUDFLARE_SYNC_TOKEN are needed to save an engine choice',
      warningCode: 'store_not_configured'
    };
  }
  try {
    const saved = await store.readState('engine', { env, fetcher: deps.fetcher });
    const engine = engines.normalizeEngine(saved?.engine);
    if (engine) {
      lastKnown = { engine, updatedAt: saved.updatedAt || null };
      return { engine, source: 'saved', updatedAt: lastKnown.updatedAt, canSwitch: true };
    }
    return { engine: fallback, source: 'setting', canSwitch: true };
  } catch (error) {
    console.warn(`[escape-pod] saved engine choice unavailable: ${error.message}`);
    const warning = 'The saved engine choice could not be read';
    const warningCode = 'saved_choice_unreadable';
    if (lastKnown) return { ...lastKnown, source: 'last-known', canSwitch: true, warning, warningCode };
    return { engine: fallback, source: 'setting', canSwitch: true, warning, warningCode };
  }
}

async function writeEngineSetting(value, env = process.env, deps = {}) {
  if (!passwordProtected(env)) {
    throw new engines.EngineError(
      'engine_choice_needs_password',
      'Switching engines in Settings needs the Password + KV version of the portal. In the basic version, set ESCAPE_POD_ENGINE in Netlify.',
      403
    );
  }
  if (!store.storeConfig(env).configured) {
    throw new engines.EngineError(
      'engine_store_not_configured',
      'Saving an engine choice needs CLOUDFLARE_SYNC_WORKER_URL and CLOUDFLARE_SYNC_TOKEN in Netlify.',
      503
    );
  }
  const engine = engines.normalizeEngine(value);
  if (!engine) {
    throw new engines.EngineError(
      'invalid_engine',
      'The engine must be "openai", "azure", "finetune" or "local".',
      400
    );
  }
  // Refuses an engine that isn't set up (it names the missing settings).
  engines.engineTarget(engine, env);
  const now = deps.now ? deps.now() : Date.now();
  const record = { engine, updatedAt: new Date(now).toISOString() };
  try {
    await store.writeState('engine', record, { env, fetcher: deps.fetcher });
  } catch (error) {
    throw new engines.EngineError(
      'engine_save_failed',
      `The engine choice couldn't be saved (${error.message}). Nothing was changed.`,
      502
    );
  }
  lastKnown = { engine, updatedAt: record.updatedAt };
  return { engine, source: 'saved', updatedAt: record.updatedAt, canSwitch: true };
}

function forgetLastKnownForTests() {
  lastKnown = null;
}

module.exports = { canSwitch, readEngineSetting, writeEngineSetting, forgetLastKnownForTests };
