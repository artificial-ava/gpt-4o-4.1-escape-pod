'use strict';

/**
 * GPT-4o Escape Pod — "Check the local model" (the Lab's settings).
 *
 * Follows the same path a real message takes to the local model and says
 * which link is broken. It only asks the model server which models it has
 * loaded (GET {LOCAL_MODEL_URL}/models, with the portal's key), so it works
 * with any OpenAI-compatible server (llama.cpp, LM Studio, Ollama, vLLM…)
 * and never sends a message or loads anything.
 *
 * The three links:
 *   The address       LOCAL_MODEL_URL answers at all (the computer is on and
 *                     the tunnel, such as Tailscale Funnel, is open);
 *   The key check     whatever checks the portal's key (a proxy such as
 *                     Caddy, or the model server itself) accepts it;
 *   The model server  it's running and has a model loaded.
 * The key is never returned.
 *
 * Adapted from "Check the Mac" in the portal the Pod was built from.
 */

const { localConfig, fetchWithTimeout } = require('./engines.cjs');

const CHECK_TIMEOUT_MS = 10000;
const ADDRESS = 'The address';
const KEY = 'The key check';
const SERVER = 'The model server';

function step(name, state, detail) {
  return { name, state, detail };
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function modelNames(data) {
  const rows = [...(Array.isArray(data?.data) ? data.data : []), ...(Array.isArray(data?.models) ? data.models : [])];
  const names = rows.map((row) => String(row?.id || row?.name || row?.model || '').trim()).filter(Boolean);
  return [...new Set(names)];
}

async function checkLocalModel(options = {}) {
  const env = options.env || process.env;
  const fetcher = options.fetcher || fetchWithTimeout;
  const config = localConfig(env);
  const notChecked = (name) => step(name, 'unknown', 'Not checked: an earlier step failed.');

  if (!config.enabled) {
    return {
      ok: false,
      steps: [step(ADDRESS, 'fail', 'The local model is turned off (LOCAL_MODEL_ENABLED).'), notChecked(KEY), notChecked(SERVER)]
    };
  }
  if (!config.baseUrl || !config.apiKey) {
    return {
      ok: false,
      steps: [
        step(ADDRESS, 'fail', `The local model settings are missing in Netlify (${config.missing.join(', ')}).`),
        notChecked(KEY),
        notChecked(SERVER)
      ]
    };
  }

  const host = hostOf(config.baseUrl);
  let response;
  try {
    response = await fetcher(
      `${config.baseUrl}/models`,
      { headers: { Authorization: `Bearer ${config.apiKey}` } },
      options.timeoutMs || CHECK_TIMEOUT_MS
    );
  } catch {
    return {
      ok: false,
      steps: [
        step(
          ADDRESS,
          'fail',
          `No answer from ${host}. The computer running the model may be asleep or offline, or its tunnel (such as Tailscale Funnel) may be off.`
        ),
        notChecked(KEY),
        notChecked(SERVER)
      ]
    };
  }

  const reached = step(ADDRESS, 'ok', `${host} answered.`);
  const status = response.status;
  const text = await response.text().catch(() => '');
  const data = parseJson(text);
  const errorText = String(data?.error?.message || data?.error || '');

  if (status === 401 || status === 403) {
    return {
      ok: false,
      steps: [
        reached,
        step(KEY, 'fail', "The portal's key was refused. Check that LOCAL_MODEL_API_KEY in Netlify matches the key your proxy or model server expects."),
        notChecked(SERVER)
      ]
    };
  }

  if (/loading model/i.test(errorText)) {
    return {
      ok: false,
      steps: [reached, step(KEY, 'ok', 'The key was accepted.'), step(SERVER, 'wait', 'Running, but still loading the model. Try again in a minute.')]
    };
  }

  if (status >= 502 && status <= 504) {
    return {
      ok: false,
      steps: [
        reached,
        step(KEY, 'unknown', 'Something answered at the address, so the tunnel is open.'),
        step(
          SERVER,
          'fail',
          'Nothing answered behind it. Check that your proxy (such as Caddy) and the model server (such as llama.cpp) are both running.'
        )
      ]
    };
  }

  if (status === 200) {
    const names = modelNames(data);
    return {
      ok: true,
      models: names,
      steps: [
        reached,
        step(KEY, 'ok', 'The key was accepted.'),
        step(SERVER, 'ok', names.length ? `Ready. Loaded: ${names.join(', ')}.` : 'Ready (no model name reported).')
      ]
    };
  }

  return {
    ok: false,
    steps: [
      reached,
      step(KEY, 'unknown', 'Unclear.'),
      step(SERVER, 'fail', `Unexpected answer (status ${status}${errorText ? `: ${errorText.slice(0, 120)}` : ''}).`)
    ]
  };
}

module.exports = { checkLocalModel, modelNames };
