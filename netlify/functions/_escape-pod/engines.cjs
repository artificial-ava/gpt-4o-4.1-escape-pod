'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — engine router.
 *
 * Decides where a companion's message goes and builds the request for it.
 *
 * Engines:
 *   - "openai":   OpenAI's Responses API. Replies shown all at once keep the
 *                 portal's own openai-proxy; streamed replies come through the
 *                 Pod, with the request built by the portal's own
 *                 openai-model-config.js (buildResponseRequest), so the model,
 *                 reasoning and verbosity settings are exactly the portal's.
 *   - "azure":    an Azure OpenAI deployment (Chat Completions), with an
 *                 optional backup deployment of the SAME model in another
 *                 region, used only when the main one is busy or failing.
 *   - "finetune": an Azure fine-tuned deployment. One try, no backup.
 *   - "local":    an OpenAI-compatible model server on your own computer
 *                 (for example llama.cpp behind a tunnel). One try, no backup.
 *
 * Flex processing (half price, slower, sometimes busy) is Ellivien's own
 * "Use Flex processing" (`useFlex`), for OpenAI on GPT-5.6 Sol. It applies to
 * OpenAI only; Azure, the fine-tune and the local model ignore it. A Flex
 * request gets one try, never a quiet retry, and is never sent at full price
 * instead: if Flex can't be used, the message is refused with a clear reason.
 *
 * Rules:
 *   - Never switches engine or model on its own. A missing setting or a
 *     failing engine is a clear error, never a quiet answer from elsewhere.
 *   - Keys are read only on the server and never appear in errors, status
 *     or metadata.
 *   - A provider rejecting the Pod's own key (401/403) is passed on as 502,
 *     so the portal never mistakes it for the person's sign-in expiring.
 *
 * Every function takes `env` (defaults to process.env), so tests can pass
 * their own settings.
 */

const { shapeForLocal, wellFormedText } = require('./local-shaping.cjs');

const ENGINE_IDS = Object.freeze(['openai', 'azure', 'finetune', 'local']);

const DEFAULT_AZURE_API_VERSION = '2024-10-21';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const DEFAULT_MAX_OUTPUT_TOKENS = 4000;
const AZURE_TIMEOUT_MS = 30000;
// A local model can take a while to read a long prompt before its first word.
const LOCAL_TIMEOUT_MS = 60000;
const RETRY_DELAY_MS = 800;
// A Flex reply can take longer to start. Its request waits past the stream's
// own 56-second deadline (stream.cjs), so that deadline's plain "took too
// long" message is the one shown, not "couldn't be reached".
const FLEX_TIMEOUT_MS = 58000;
// "Busy or temporarily broken": worth one more try, then the backup.
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

// Request fields Azure's Chat Completions API (2024-10-21) does not accept.
// The deployment in the address replaces `model`.
const AZURE_UNSUPPORTED_FIELDS = Object.freeze([
  'model',
  'prompt_cache_key',
  'prompt_cache_retention',
  'store'
]);
// Request fields a local OpenAI-compatible server may not understand.
const LOCAL_UNSUPPORTED_FIELDS = Object.freeze(['prompt_cache_key', 'prompt_cache_retention', 'store']);

// `params` carries the details in a message (such as which settings are
// missing), so the page can show it in the portal's chosen language.
class EngineError extends Error {
  constructor(code, message, statusCode = 500, engine = '', params = null) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.statusCode = statusCode;
    this.engine = engine;
    this.params = params;
  }
}

// ── Settings ───────────────────────────────────────────────────────────────

function setting(env, name) {
  return String(env[name] || '').trim();
}

function normalizeEngine(value) {
  const engine = String(value || '').trim().toLowerCase();
  return ENGINE_IDS.includes(engine) ? engine : '';
}

// The engine chosen in Netlify settings. Unset or unknown means OpenAI, the
// portal's original engine.
function configuredEngine(env = process.env) {
  return normalizeEngine(setting(env, 'ESCAPE_POD_ENGINE')) || 'openai';
}

// Accepts an Azure endpoint with or without a trailing slash or /openai(/v1).
function normalizeAzureEndpoint(value) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/openai(\/v1)?$/i, '');
}

function azureConfig(env = process.env, prefix = 'AZURE_OPENAI', defaults = {}) {
  const endpoint = normalizeAzureEndpoint(setting(env, `${prefix}_ENDPOINT`));
  const apiKey = setting(env, `${prefix}_API_KEY`);
  const deployment = setting(env, `${prefix}_DEPLOYMENT`) || defaults.deployment || '';
  const apiVersion =
    setting(env, `${prefix}_API_VERSION`) ||
    setting(env, 'AZURE_OPENAI_API_VERSION') ||
    DEFAULT_AZURE_API_VERSION;
  const missing = [
    endpoint ? '' : `${prefix}_ENDPOINT`,
    apiKey ? '' : `${prefix}_API_KEY`,
    deployment ? '' : `${prefix}_DEPLOYMENT`
  ].filter(Boolean);
  return { endpoint, apiKey, deployment, apiVersion, missing, configured: missing.length === 0 };
}

// The optional second deployment of the SAME model in another region.
function azureBackupConfig(env = process.env) {
  return azureConfig(env, 'AZURE_OPENAI_BACKUP');
}

// The fine-tuned deployment. AZURE_FINETUNE_DEPLOYMENT is also the name the
// fine-tune switch creates and deletes, so both always agree; unset, both
// use DEFAULT_FINETUNE_DEPLOYMENT.
// It uses AZURE_FINETUNE_API_VERSION if set, else the main Azure version.
const DEFAULT_FINETUNE_DEPLOYMENT = 'escape-pod-finetune';

function finetuneConfig(env = process.env) {
  return azureConfig(env, 'AZURE_FINETUNE', { deployment: DEFAULT_FINETUNE_DEPLOYMENT });
}

// The Azure resource's name, read from its endpoint
// (https://<name>.openai.azure.com, .cognitiveservices.azure.com or
// .services.ai.azure.com). '' when the address isn't one of those. Usually the
// same as the resource's name, but Azure lets it differ; FINETUNE_ACCOUNT
// wins when set.
const AZURE_ENDPOINT_HOSTS = /^([a-z0-9][a-z0-9-]*)\.(?:openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/i;

function accountFromEndpoint(endpoint) {
  try {
    const match = AZURE_ENDPOINT_HOSTS.exec(new URL(String(endpoint || '').trim()).hostname);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function localEnabled(env) {
  return !['false', 'off', '0', 'no'].includes(setting(env, 'LOCAL_MODEL_ENABLED').toLowerCase());
}

// Each local model has its own best temperature. Unset: none is sent.
function localTemperature(env) {
  const raw = setting(env, 'LOCAL_MODEL_TEMPERATURE');
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 2 ? value : null;
}

// Accepts the server address with or without /v1 or /chat/completions.
function normalizeLocalUrl(value) {
  let url = String(value || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
  if (url && !/\/v1$/i.test(url)) url = `${url}/v1`;
  return url;
}

function localConfig(env = process.env) {
  const baseUrl = normalizeLocalUrl(setting(env, 'LOCAL_MODEL_URL'));
  const model = setting(env, 'LOCAL_MODEL_NAME');
  const apiKey = setting(env, 'LOCAL_MODEL_API_KEY');
  const enabled = localEnabled(env);
  const missing = [
    baseUrl ? '' : 'LOCAL_MODEL_URL',
    model ? '' : 'LOCAL_MODEL_NAME',
    apiKey ? '' : 'LOCAL_MODEL_API_KEY'
  ].filter(Boolean);
  return {
    baseUrl,
    model,
    apiKey,
    enabled,
    temperature: localTemperature(env),
    missing,
    configured: enabled && missing.length === 0
  };
}

function maxOutputTokens(env = process.env) {
  const raw = setting(env, 'ESCAPE_POD_MAX_OUTPUT_TOKENS') || setting(env, 'OPENAI_MAX_OUTPUT_TOKENS');
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_OUTPUT_TOKENS;
  return Math.min(Math.max(parsed, 64), 128000);
}

// ── Flex processing ────────────────────────────────────────────────────────

// The page's Flex choice: left out means Standard; anything but true or false
// is refused, as Ellivien's own proxy does.
function flexChoice(payload, field) {
  const value = payload[field];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new EngineError('invalid_flex', 'Invalid Flex selection', 400);
  return value;
}

function isFlexBody(body) {
  return Boolean(body) && body.service_tier === 'flex';
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

// Safe to show in the browser: what is set up and what is missing. No keys.
function publicStatus(env = process.env) {
  const azure = azureConfig(env);
  const backup = azureBackupConfig(env);
  const finetune = finetuneConfig(env);
  const local = localConfig(env);
  return {
    engine: configuredEngine(env),
    openai: {
      configured: Boolean(setting(env, 'OPENAI_API_KEY')),
      missing: setting(env, 'OPENAI_API_KEY') ? [] : ['OPENAI_API_KEY']
    },
    azure: {
      configured: azure.configured,
      deployment: azure.deployment,
      host: hostOf(azure.endpoint),
      missing: azure.missing,
      backup: backup.configured
        ? { configured: true, deployment: backup.deployment, host: hostOf(backup.endpoint) }
        : { configured: false }
    },
    finetune: {
      configured: finetune.configured,
      deployment: finetune.deployment,
      host: hostOf(finetune.endpoint),
      missing: finetune.missing
    },
    local: {
      configured: local.configured,
      enabled: local.enabled,
      model: local.model,
      host: hostOf(local.baseUrl),
      missing: local.missing
    }
  };
}

// ── Building a request ─────────────────────────────────────────────────────

// Saved messages can carry the portal's own notes: Ellivien's Password + KV
// page adds a timestamp, and the Lab adds speed-test and setup notes. Models
// take only who said it and what was said (OpenAI refuses anything else), so
// every request gets a copy with just role and content. The saved chat keeps
// its notes.
function providerMessages(messages) {
  return messages.map((message) =>
    message && typeof message === 'object' ? { role: message.role, content: message.content } : message
  );
}

// The portal sends [{ role, content }, …]. Returns a Chat Completions body.
function chatBody(messages, env = process.env) {
  if (!Array.isArray(messages)) {
    throw new EngineError('invalid_messages', 'messages must be an array', 400);
  }
  return { messages: providerMessages(messages), max_tokens: maxOutputTokens(env) };
}

// The request for one message. OpenAI's is built by the portal's own
// openai-model-config.js, which sits one folder up from _escape-pod/.
function loadPortalModelConfig() {
  try {
    return require('../openai-model-config.js');
  } catch (error) {
    throw new EngineError(
      'openai_config_missing',
      "The portal's netlify/functions/openai-model-config.js wasn't found next to the Escape Pod's _escape-pod folder, so streamed OpenAI replies can't be built.",
      500,
      'openai'
    );
  }
}

function requestBody(target, payload = {}, env = process.env, deps = {}) {
  if (!Array.isArray(payload.messages)) {
    throw new EngineError('invalid_messages', 'messages must be an array', 400);
  }
  payload = { ...payload, messages: providerMessages(payload.messages) };
  const useFlex = flexChoice(payload, 'useFlex');
  if (target.engine !== 'openai') return chatBody(payload.messages, env);
  const portal = deps.buildResponseRequest ? null : loadPortalModelConfig();
  const build = deps.buildResponseRequest || portal.buildResponseRequest;
  const request = { messages: payload.messages, reasoningEffort: payload.reasoningEffort, verbosity: payload.verbosity };
  if (!useFlex) return build(request, env);
  // Only a portal whose own openai-model-config.js offers Flex for its model
  // (Ellivien's update of 25 December 2026, with GPT-5.6 Sol) gets a Flex
  // request. An older one would quietly send it at full price.
  const readConfig = deps.getModelConfig || (portal && portal.getModelConfig);
  const config = typeof readConfig === 'function' ? readConfig(env) : null;
  if (!config || config.supportsFlex !== true) {
    throw new EngineError(
      'openai_flex_unsupported',
      "This portal's OpenAI model can't use Flex, so nothing was sent. Turn off Use Flex processing in Display & context to use Standard.",
      400,
      'openai'
    );
  }
  return build({ ...request, useFlex: true }, env);
}

function openaiTarget(env) {
  const apiKey = setting(env, 'OPENAI_API_KEY');
  if (!apiKey) throw notConfigured('openai', 'OpenAI', ['OPENAI_API_KEY']);
  return {
    engine: 'openai',
    protocol: 'responses',
    route: 'primary',
    deployment: '',
    timeoutMs: AZURE_TIMEOUT_MS,
    url: OPENAI_RESPONSES_URL,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    backup: null,
    prepareBody(body) {
      return body;
    }
  };
}

function azureTarget(config, route, engine = 'azure') {
  return {
    engine,
    protocol: 'chat',
    route,
    deployment: config.deployment,
    timeoutMs: AZURE_TIMEOUT_MS,
    url:
      `${config.endpoint}/openai/deployments/${encodeURIComponent(config.deployment)}` +
      `/chat/completions?api-version=${encodeURIComponent(config.apiVersion)}`,
    headers: { 'Content-Type': 'application/json', 'api-key': config.apiKey },
    backup: null,
    prepareBody(body) {
      const next = { ...body };
      for (const field of AZURE_UNSUPPORTED_FIELDS) delete next[field];
      return next;
    }
  };
}

function localTarget(config) {
  return {
    engine: 'local',
    protocol: 'chat',
    route: 'primary',
    deployment: config.model,
    timeoutMs: LOCAL_TIMEOUT_MS,
    url: `${config.baseUrl}/chat/completions`,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
    backup: null,
    prepareBody(body) {
      const next = { ...body, model: config.model };
      for (const field of LOCAL_UNSUPPORTED_FIELDS) delete next[field];
      if (config.temperature !== null) next.temperature = config.temperature;
      // Strict turn-taking and a layout the model can reuse (local-shaping.cjs).
      // A warm-up (warmup-handler.cjs) leaves out the notes that change.
      const warmup = next.escapePodWarmup === true;
      delete next.escapePodWarmup;
      next.messages = shapeForLocal(next.messages, { warmup });
      return next;
    }
  };
}

function notConfigured(engine, label, missing) {
  return new EngineError(
    `${engine}_not_configured`,
    `${label} is chosen, but it isn't set up yet (missing ${missing.join(', ')}). Add those settings in Netlify, or choose another engine.`,
    503,
    engine,
    { missing }
  );
}

// Where a message for `engine` goes. OpenAI isn't the Pod's job.
function engineTarget(engine, env = process.env) {
  const id = normalizeEngine(engine);
  if (!id) {
    throw new EngineError('unknown_engine', `Unknown engine "${String(engine)}".`, 400);
  }
  if (id === 'openai') return openaiTarget(env);
  if (id === 'local') {
    const config = localConfig(env);
    if (!config.enabled) {
      throw new EngineError(
        'local_disabled',
        'The local model is chosen, but it is turned off (LOCAL_MODEL_ENABLED). Turn it on, or choose another engine.',
        503,
        'local'
      );
    }
    if (!config.configured) throw notConfigured('local', 'The local model', config.missing);
    return localTarget(config);
  }
  if (id === 'finetune') {
    const config = finetuneConfig(env);
    if (!config.configured) throw notConfigured('finetune', 'The fine-tune', config.missing);
    return azureTarget(config, 'primary', 'finetune');
  }
  const config = azureConfig(env);
  if (!config.configured) throw notConfigured('azure', 'Azure', config.missing);
  const target = azureTarget(config, 'primary');
  const backup = azureBackupConfig(env);
  target.backup = backup.configured ? azureTarget(backup, 'backup') : null;
  return target;
}

function requestInit(target, body, signal) {
  return {
    method: 'POST',
    headers: target.headers,
    // Half an emoji breaks llama.cpp's JSON reader; Azure doesn't mind.
    body: JSON.stringify(target.prepareBody(body), target.engine === 'local' ? wellFormedText : undefined),
    ...(signal ? { signal } : {})
  };
}

// ── Sending ────────────────────────────────────────────────────────────────

async function fetchWithTimeout(url, init = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const parent = init.signal;
  const onParentAbort = () => controller.abort(parent.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener?.('abort', onParentAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function localUnreachable(detail = '') {
  return jsonResponse(503, {
    error:
      "The local model isn't answering right now. The computer running it may be asleep, or its model server may be off. Wake it and try again, or choose another engine.",
    errorCode: 'local_unreachable',
    engine: 'local',
    ...(detail ? { details: detail } : {})
  });
}

function finetuneWaking() {
  return jsonResponse(409, {
    error: 'The fine-tune is still waking up (it takes a few minutes). Try again in a moment.',
    errorCode: 'finetune_waking',
    engine: 'finetune'
  });
}

async function discardBody(response) {
  try {
    await response?.body?.cancel?.();
  } catch {}
}

const isTimeout = (error) => error?.name === 'AbortError' || error?.name === 'TimeoutError';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a Chat Completions request to `target`.
 *   - local: one try. No answer, or the tunnel's own 502/503/504, becomes a
 *     plain "isn't answering" message.
 *   - finetune: one try. Azure's "not there yet" answers (404, or 400
 *     BadRequestForDependentService) become "still waking up".
 *     `options.onFinetuneAnswered` is called after a successful answer.
 *   - azure and openai: try; if busy or failing (408/429/5xx), wait briefly
 *     and try once more; if it still fails and a backup is set up (Azure
 *     only), try the backup. A timeout skips the second try and goes
 *     straight to the backup.
 * Never switches engine or model. Returns { response, target }, where target
 * is the one that answered (or the last one tried).
 */
async function sendChat(target, body, options = {}) {
  const fetcher = options.fetcher || fetchWithTimeout;
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  const wait = options.wait || pause;
  const timeoutMs = options.timeoutMs || target.timeoutMs;
  const init = () => requestInit(target, body, options.signal);

  if (target.engine === 'local') {
    try {
      const response = await fetcher(target.url, init(), timeoutMs);
      if ([502, 503, 504].includes(response.status)) {
        await discardBody(response);
        return { response: localUnreachable(`HTTP ${response.status}`), target };
      }
      return { response, target };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      return { response: localUnreachable(error.message), target };
    }
  }

  if (target.engine === 'finetune') {
    const response = await fetcher(target.url, init(), timeoutMs);
    let waking = response.status === 404;
    if (response.status === 400) {
      const detail = await response
        .clone()
        .json()
        .catch(() => ({}));
      waking = detail?.error?.code === 'BadRequestForDependentService';
    }
    if (waking) {
      await discardBody(response);
      return { response: finetuneWaking(), target };
    }
    if (response.ok && typeof options.onFinetuneAnswered === 'function') {
      await Promise.resolve(options.onFinetuneAnswered()).catch(() => {});
    }
    return { response, target };
  }

  // A Flex request gets one try: Flex's own "busy" goes back to the person,
  // who chooses whether to try again.
  const flex = isFlexBody(body);
  const attempts = flex ? [target] : [target, target, ...(target.backup ? [target.backup] : [])];
  let lastResponse = null;
  let lastTarget = target;
  let lastError = null;
  for (let index = 0; index < attempts.length; index += 1) {
    const current = attempts[index];
    if (index === 1) {
      if (lastError && isTimeout(lastError)) continue;
      await wait(retryDelayMs);
    }
    try {
      const response = await fetcher(
        current.url,
        requestInit(current, body, options.signal),
        options.timeoutMs || (flex ? FLEX_TIMEOUT_MS : current.timeoutMs)
      );
      if (!RETRYABLE_STATUSES.has(response.status) || index === attempts.length - 1) {
        await discardBody(lastResponse);
        return { response, target: current };
      }
      await discardBody(lastResponse);
      lastResponse = response;
      lastTarget = current;
      lastError = null;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (index === attempts.length - 1) {
        if (lastResponse) return { response: lastResponse, target: lastTarget };
        throw error;
      }
      lastError = error;
    }
  }
  if (lastResponse) return { response: lastResponse, target: lastTarget };
  throw lastError || new Error('Chat request failed');
}

// ── Answers for the browser ────────────────────────────────────────────────

// A provider rejecting OUR key is a server problem, not a sign-in problem.
function clientStatus(upstreamStatus) {
  const status = Number(upstreamStatus) || 502;
  return status === 401 || status === 403 ? 502 : status;
}

function errorBody(error) {
  return {
    error: error.message,
    errorCode: error.code || 'engine_error',
    engine: error.engine || '',
    ...(error.params ? { params: error.params } : {})
  };
}

// llama.cpp reports errors as { error: { message } }. Its parse errors quote
// the request after "last read:", which can hold private text, so that part
// is dropped.
function localErrorText(error) {
  if (typeof error === 'string') return error;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (!message) return '';
  const short = message.split('; last read:')[0].trim();
  const capped = short.length > 300 ? `${short.slice(0, 300).trimEnd()}…` : short;
  return `The local model turned the message down: ${capped}`;
}

// Non-secret details about who answered.
function publicMetadata(target, responseModel = '') {
  return {
    engine: target.engine,
    route: target.route || 'primary',
    deployment: target.deployment || '',
    model: String(responseModel || '')
  };
}

module.exports = {
  ENGINE_IDS,
  DEFAULT_AZURE_API_VERSION,
  AZURE_UNSUPPORTED_FIELDS,
  LOCAL_UNSUPPORTED_FIELDS,
  EngineError,
  normalizeEngine,
  configuredEngine,
  azureConfig,
  azureBackupConfig,
  finetuneConfig,
  DEFAULT_FINETUNE_DEPLOYMENT,
  accountFromEndpoint,
  localConfig,
  maxOutputTokens,
  providerMessages,
  isFlexBody,
  publicStatus,
  chatBody,
  requestBody,
  engineTarget,
  requestInit,
  fetchWithTimeout,
  sendChat,
  clientStatus,
  errorBody,
  localErrorText,
  publicMetadata
};
