'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — saved settings, kept in the portal's existing
 * Cloudflare store (the PORTAL_STORAGE namespace behind its sync Worker).
 *
 * The Pod adds one route to that Worker, /api/escape-pod/<name>
 * (integrations/ellivien-portal/cloudflare-worker-escape-pod-route.txt), and
 * calls it from the server with the portal's existing CLOUDFLARE_SYNC_WORKER_URL
 * and CLOUDFLARE_SYNC_TOKEN, the same way Ellivien MemFrags reads its library.
 * No new Worker, store, password or credential.
 *
 * Cloudflare's store shows a saved change at once in the location where it
 * was saved, and can take up to about a minute elsewhere. Every save and
 * read here comes from the portal's Netlify functions, which run in one
 * place, so they should all see the newest value.
 */

const { fetchWithTimeout } = require('./engines.cjs');

const NAMES = Object.freeze(['engine', 'finetune']);
const TIMEOUT_MS = 3000;

class StateStoreError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'StateStoreError';
    this.status = status;
  }
}

function storeConfig(env = process.env) {
  const workerUrl = String(env.CLOUDFLARE_SYNC_WORKER_URL || '').trim().replace(/\/+$/, '');
  const token = String(env.CLOUDFLARE_SYNC_TOKEN || '').trim();
  return { workerUrl, token, configured: Boolean(workerUrl && token) };
}

function storeUrl(config, name) {
  if (!NAMES.includes(name)) throw new StateStoreError(`Unknown Escape Pod setting "${name}"`);
  return `${config.workerUrl}/api/escape-pod/${name}`;
}

async function readState(name, { env = process.env, fetcher = fetchWithTimeout } = {}) {
  const config = storeConfig(env);
  if (!config.configured) throw new StateStoreError('The Cloudflare sync settings are missing');
  const response = await fetcher(
    storeUrl(config, name),
    { method: 'GET', headers: { Authorization: `Bearer ${config.token}` } },
    TIMEOUT_MS
  );
  if (!response.ok) {
    throw new StateStoreError(`The Cloudflare store answered ${response.status}`, response.status);
  }
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || !('value' in data)) {
    throw new StateStoreError('The Cloudflare store gave an unexpected answer (is the Escape Pod route merged?)');
  }
  return data.value;
}

async function writeState(name, value, { env = process.env, fetcher = fetchWithTimeout } = {}) {
  const config = storeConfig(env);
  if (!config.configured) throw new StateStoreError('The Cloudflare sync settings are missing');
  const response = await fetcher(
    storeUrl(config, name),
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ value })
    },
    TIMEOUT_MS
  );
  if (!response.ok) {
    throw new StateStoreError(`The Cloudflare store answered ${response.status}`, response.status);
  }
  return value;
}

module.exports = { NAMES, StateStoreError, storeConfig, readState, writeState };
