'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the fine-tune switch.
 *
 * Works with a fine-tune of GPT-4o (gpt-4o-2024-08-06) or GPT-4.1
 * (gpt-4.1-2025-04-14). "Awake" means the deployment exists and "asleep"
 * means it has been deleted. The fine-tuned model itself is never touched.
 *
 * GPT-4o (and anything else on Standard or GlobalStandard): Azure bills the
 * deployment by the hour for as long as it EXISTS ($1.70 an hour for
 * Standard, per Microsoft), so it's only awake for a set number of minutes.
 *   - Minutes: FINETUNE_DAILY_MINUTES a day (30), counted by days in
 *     FINETUNE_TIME_ZONE (UTC unless set). Unused minutes roll over, but at
 *     most FINETUNE_MAX_MINUTES (60) are ever available. Time counts from
 *     the wake request, before Azure starts creating (and billing),
 *     including the few minutes it takes to come up. At least 5 minutes are
 *     needed to wake.
 *   - Sleep happens on its own (the scheduled check runs every minute) when
 *     no message has used it for FINETUNE_IDLE_MINUTES (10), counted from
 *     when it's awake, or the minutes run out. If Azure gives up creating
 *     it, it's put back to sleep and the pill says so. It's never woken
 *     without a tap.
 *
 * GPT-4.1 (free hosting): Azure's Developer deployment type has no hourly
 * fee, only the per-token cost of each message, but Azure may remove a
 * Developer deployment 24 hours after it's created. FINETUNE_SKU defaults to
 * Developer (capacity 50) when FINETUNE_MODEL starts with gpt-4.1. There
 * are no minutes and no sleeping when quiet. Instead, while awake, the
 * scheduled check:
 *   - refreshes it once it's 20 hours old and nobody has used it for 30
 *     minutes, so the 24 hours start again during a quiet spell;
 *   - rebuilds it if Azure removes it anyway (checked every 5 minutes, or
 *     on the next minute after a chat found it missing).
 * A message sent while it's asleep wakes it. Only the deployment type
 * decides this, never the model name alone: with FINETUNE_SKU set to
 * Standard or GlobalStandard, a GPT-4.1 fine-tune works like GPT-4o, so
 * nothing that bills by the hour is ever woken without a tap.
 *
 * For both: every 15 minutes while asleep, the check deletes any fine-tune
 * deployment the saved state doesn't know about, so a lost state can never
 * leave it running.
 *
 * Azure sign-in: an app registration (FINETUNE_TENANT_ID, _CLIENT_ID,
 * _CLIENT_SECRET) with permission to manage deployments on the fine-tune's
 * Azure OpenAI resource (for example the "Cognitive Services Contributor"
 * role on it). The state is kept in the portal's Cloudflare store
 * (state-store.cjs, key escape-pod-finetune).
 *
 * Adapted from the fine-tune switch of the portal the Pod was built from.
 */

const store = require('./state-store.cjs');
const { fetchWithTimeout, DEFAULT_FINETUNE_DEPLOYMENT, accountFromEndpoint } = require('./engines.cjs');
const { passwordProtected } = require('./auth.cjs');

const ARM_API_VERSION = '2024-10-01';
const MIN_WAKE_MINUTES = 5;
const WARN_MINUTES = 5;
const STRAY_CHECK_MS = 15 * 60 * 1000;
const MINUTE = 60 * 1000;
const SEEN_RECENTLY_MS = 45 * 1000;
// The optional ready notification (finetune-watch.cjs): check every 15
// seconds, for up to 12 minutes, whether the woken fine-tune answers.
const WATCH_LIMIT_MS = 12 * MINUTE;
const WATCH_INTERVAL_MS = 15 * 1000;
// Free hosting (Developer deployments).
const FREE_CHECK_MS = 5 * MINUTE;
const FREE_REFRESH_AGE_MS = 20 * 60 * MINUTE;
const FREE_REFRESH_QUIET_MINUTES = 30;
const FREE_DEFAULT_CAPACITY = 50;

// `params` carries a message's details, so the page can show it in the
// portal's chosen language.
class FinetuneControlError extends Error {
  constructor(code, message, statusCode = 500, params = null) {
    super(message);
    this.name = 'FinetuneControlError';
    this.code = code;
    this.statusCode = statusCode;
    this.params = params;
  }
}

// ── Settings ───────────────────────────────────────────────────────────────

function setting(env, name, fallback = '') {
  return String(env[name] || '').trim() || fallback;
}

function wholeNumber(env, name, fallback, min, max) {
  const value = Number.parseInt(setting(env, name), 10);
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

function validTimeZone(name) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// GPT-4.1 fine-tunes (gpt-4.1, -mini, -nano) can use Azure's Developer
// deployment type, which has no hourly hosting fee. Anything else defaults
// to GlobalStandard, which does.
function defaultSku(model) {
  return /^gpt-4\.1(?![0-9])/i.test(String(model || '').trim()) ? 'Developer' : 'GlobalStandard';
}

function isFreeHosting(sku) {
  return String(sku || '').trim().toLowerCase() === 'developer';
}

function controlConfig(env = process.env) {
  const timeZone = setting(env, 'FINETUNE_TIME_ZONE', 'UTC');
  const daily = wholeNumber(env, 'FINETUNE_DAILY_MINUTES', 30, 1, 1440);
  const config = {
    tenantId: setting(env, 'FINETUNE_TENANT_ID'),
    clientId: setting(env, 'FINETUNE_CLIENT_ID'),
    clientSecret: setting(env, 'FINETUNE_CLIENT_SECRET'),
    subscriptionId: setting(env, 'FINETUNE_SUBSCRIPTION_ID'),
    resourceGroup: setting(env, 'FINETUNE_RESOURCE_GROUP'),
    // Unset: read from the fine-tune's endpoint (engines.accountFromEndpoint).
    account: setting(env, 'FINETUNE_ACCOUNT') || accountFromEndpoint(setting(env, 'AZURE_FINETUNE_ENDPOINT')),
    accountFromEndpoint: !setting(env, 'FINETUNE_ACCOUNT'),
    model: setting(env, 'FINETUNE_MODEL'),
    // The same name the chat uses, so waking and chatting always agree.
    deployment: setting(env, 'AZURE_FINETUNE_DEPLOYMENT', DEFAULT_FINETUNE_DEPLOYMENT),
    modelVersion: setting(env, 'FINETUNE_MODEL_VERSION', '1'),
    sku: setting(env, 'FINETUNE_SKU', defaultSku(setting(env, 'FINETUNE_MODEL'))),
    capacity: 0,
    raiPolicy: setting(env, 'FINETUNE_RAI_POLICY'),
    dailyMinutes: daily,
    maxMinutes: Math.max(daily, wholeNumber(env, 'FINETUNE_MAX_MINUTES', 60, 1, 1440)),
    idleMinutes: wholeNumber(env, 'FINETUNE_IDLE_MINUTES', 10, 1, 1440),
    timeZone: validTimeZone(timeZone) ? timeZone : 'UTC',
    timeZoneWarning: validTimeZone(timeZone) ? '' : `FINETUNE_TIME_ZONE "${timeZone}" isn't a time zone; using UTC`
  };
  config.freeHosting = isFreeHosting(config.sku);
  config.capacity = wholeNumber(env, 'FINETUNE_CAPACITY', config.freeHosting ? FREE_DEFAULT_CAPACITY : 8, 1, 1000);
  config.missing = [
    ['FINETUNE_TENANT_ID', config.tenantId],
    ['FINETUNE_CLIENT_ID', config.clientId],
    ['FINETUNE_CLIENT_SECRET', config.clientSecret],
    ['FINETUNE_SUBSCRIPTION_ID', config.subscriptionId],
    ['FINETUNE_RESOURCE_GROUP', config.resourceGroup],
    ['FINETUNE_ACCOUNT', config.account],
    ['FINETUNE_MODEL', config.model],
    ['AZURE_FINETUNE_DEPLOYMENT', config.deployment]
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (!store.storeConfig(env).configured) {
    config.missing.push('CLOUDFLARE_SYNC_WORKER_URL', 'CLOUDFLARE_SYNC_TOKEN');
  }
  config.passwordProtected = passwordProtected(env);
  config.configured = config.missing.length === 0 && config.passwordProtected;
  return config;
}

// ── Azure ──────────────────────────────────────────────────────────────────

function deploymentUrl(config) {
  return (
    `https://management.azure.com/subscriptions/${encodeURIComponent(config.subscriptionId)}` +
    `/resourceGroups/${encodeURIComponent(config.resourceGroup)}` +
    `/providers/Microsoft.CognitiveServices/accounts/${encodeURIComponent(config.account)}` +
    `/deployments/${encodeURIComponent(config.deployment)}?api-version=${ARM_API_VERSION}`
  );
}

async function azureToken(config, fetcher) {
  const response = await fetcher(
    `https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: 'https://management.azure.com/.default'
      }).toString()
    },
    15000
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new FinetuneControlError(
      'finetune_azure_signin_failed',
      `Azure sign-in for the fine-tune switch failed (${response.status}${data.error ? `: ${data.error}` : ''}). Check the FINETUNE_TENANT_ID, _CLIENT_ID and _CLIENT_SECRET settings.`,
      502,
      { status: response.status }
    );
  }
  return data.access_token;
}

async function armRequest(method, config, deps, body) {
  const token = await azureToken(config, deps.azureFetcher);
  const response = await deps.azureFetcher(
    deploymentUrl(config),
    {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    },
    20000
  );
  const data = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, data };
}

// → null when there is no deployment, else { provisioningState }.
async function readDeployment(config, deps) {
  const res = await armRequest('GET', config, deps);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new FinetuneControlError(
      'finetune_azure_error',
      `Azure couldn't report the fine-tune's status (${res.status}${res.data?.error?.code ? `: ${res.data.error.code}` : ''}).`,
      502,
      { status: res.status }
    );
  }
  return { provisioningState: String(res.data?.properties?.provisioningState || 'Unknown') };
}

async function createDeployment(config, deps) {
  const res = await armRequest('PUT', config, deps, {
    sku: { name: config.sku, capacity: config.capacity },
    properties: {
      model: { format: 'OpenAI', name: config.model, version: config.modelVersion },
      ...(config.raiPolicy ? { raiPolicyName: config.raiPolicy } : {})
    }
  });
  if (!res.ok) {
    const detail = res.data?.error?.message || res.data?.error?.code || `HTTP ${res.status}`;
    const notFound = res.status === 404 || /not ?found/i.test(String(res.data?.error?.code || ''));
    const hint =
      notFound && config.accountFromEndpoint
        ? ` The Pod read the resource name "${config.account}" from AZURE_FINETUNE_ENDPOINT; if your fine-tune's Azure resource is named differently, set FINETUNE_ACCOUNT to its name.`
        : '';
    throw new FinetuneControlError('finetune_wake_failed', `Azure couldn't wake the fine-tune: ${String(detail).replace(/\.?$/, '.')}${hint}`, 502, {
      detail: String(detail),
      ...(hint ? { account: config.account } : {})
    });
  }
}

async function deleteDeployment(config, deps) {
  const res = await armRequest('DELETE', config, deps);
  if (!res.ok && res.status !== 404) {
    throw new FinetuneControlError(
      'finetune_sleep_failed',
      `Azure couldn't put the fine-tune to sleep (${res.status}). It may still be billing; try again.`,
      502,
      { status: res.status }
    );
  }
}

// ── Minutes ────────────────────────────────────────────────────────────────

function localDate(ms, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(ms));
}

function daysBetween(fromDate, toDate) {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  return Number.isFinite(from) && Number.isFinite(to) ? Math.round((to - from) / 86400000) : 0;
}

function freshState(nowMs, config) {
  return { balance: config.dailyMinutes, accruedOn: localDate(nowMs, config.timeZone), awake: null, history: [] };
}

// Adds the daily minutes for each new local day, never above the maximum.
function accrue(state, nowMs, config) {
  const today = localDate(nowMs, config.timeZone);
  const days = daysBetween(state.accruedOn, today);
  if (days > 0) {
    state.balance = Math.min(config.maxMinutes, Number(state.balance || 0) + config.dailyMinutes * days);
    state.accruedOn = today;
  }
  return state;
}

function minutesAwake(state, nowMs) {
  if (!state.awake) return 0;
  return Math.max(0, (nowMs - Number(state.awake.startedAt)) / MINUTE);
}

function minutesLeft(state, nowMs) {
  return Math.max(0, Number(state.balance || 0) - minutesAwake(state, nowMs));
}

// Quiet minutes count only once it's awake: Azure can take more than the
// quiet minutes to create the deployment, and a wake still being created
// isn't idle.
function idleMinutes(state, nowMs) {
  if (!state.awake.readyAt) return 0;
  return (nowMs - Math.max(Number(state.awake.lastUsedAt || 0), Number(state.awake.readyAt))) / MINUTE;
}

// Azure gave up creating the deployment.
function wakeFailed(deployment) {
  return Boolean(deployment) && /^(failed|canceled)$/i.test(deployment.provisioningState);
}

// The last wake failed on Azure's side, in the last half hour.
function recentWakeFailure(state, nowMs) {
  const last = state.history[state.history.length - 1];
  return Boolean(last && last.reason === 'wake-failed' && nowMs - Number(last.endedAt) < 30 * MINUTE);
}

function settle(state, nowMs, reason) {
  const spent = minutesAwake(state, nowMs);
  state.balance = Math.max(0, Number(state.balance || 0) - spent);
  state.history = [
    ...state.history,
    { startedAt: state.awake.startedAt, endedAt: nowMs, minutes: Math.round(spent * 10) / 10, reason }
  ].slice(-30);
  state.awake = null;
}

// ── State ──────────────────────────────────────────────────────────────────

function defaultDeps(deps = {}) {
  return {
    env: deps.env || process.env,
    azureFetcher: deps.azureFetcher || fetchWithTimeout,
    storeFetcher: deps.storeFetcher,
    now: deps.now || (() => Date.now())
  };
}

async function loadState(nowMs, config, deps) {
  const saved = await store.readState('finetune', { env: deps.env, fetcher: deps.storeFetcher });
  const state =
    saved && typeof saved === 'object'
      ? { ...freshState(nowMs, config), ...saved, history: saved.history || [] }
      : freshState(nowMs, config);
  return accrue(state, nowMs, config);
}

async function saveState(state, deps) {
  await store.writeState('finetune', state, { env: deps.env, fetcher: deps.storeFetcher });
}

function requireConfigured(config) {
  if (!config.passwordProtected) {
    throw new FinetuneControlError(
      'finetune_needs_password',
      'The fine-tune switch needs the Password + KV version of the portal, so only you can wake it.',
      403
    );
  }
  if (!config.configured) {
    throw new FinetuneControlError(
      'finetune_switch_not_configured',
      `The fine-tune switch isn't set up yet (missing ${config.missing.join(', ')}).`,
      503,
      { missing: config.missing }
    );
  }
}

function publicStatus(state, nowMs, deployment, config) {
  if (config.freeHosting) return freeStatus(state, deployment);
  const settings = {
    dailyMinutes: config.dailyMinutes,
    maxMinutes: config.maxMinutes,
    idleMinutes: config.idleMinutes,
    timeZone: config.timeZone,
    ...(config.timeZoneWarning ? { warning: config.timeZoneWarning } : {})
  };
  const left = minutesLeft(state, nowMs);
  if (!state.awake) {
    return {
      state: 'asleep',
      minutesAvailable: Math.floor(left),
      canWake: left >= MIN_WAKE_MINUTES,
      ...(recentWakeFailure(state, nowMs) ? { wakeFailed: true } : {}),
      ...settings
    };
  }
  const ready = Boolean(state.awake.readyAt) || deployment?.provisioningState === 'Succeeded';
  return {
    state: ready ? 'awake' : 'waking',
    minutesLeft: Math.floor(left),
    sleepsInMinutes: Math.max(0, Math.ceil(Math.min(left, config.idleMinutes - idleMinutes(state, nowMs)))),
    warn: left <= WARN_MINUTES,
    startedAt: state.awake.startedAt,
    azureState: deployment?.provisioningState || '',
    ...settings
  };
}

// Free hosting: no minutes. `refreshing` while it's being rebuilt.
function freeStatus(state, deployment) {
  if (!state.awake) return { state: 'asleep', freeHosting: true, canWake: true };
  const ready = !state.awake.rebuild && (Boolean(state.awake.readyAt) || deployment?.provisioningState === 'Succeeded');
  return {
    state: ready ? 'awake' : 'waking',
    freeHosting: true,
    ...(state.awake.rebuild ? { refreshing: true } : {}),
    startedAt: state.awake.startedAt,
    azureState: deployment?.provisioningState || ''
  };
}

// ── Actions ────────────────────────────────────────────────────────────────

async function getStatus(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  if (!config.configured) {
    return { state: 'unavailable', configured: false, missing: config.missing, passwordProtected: config.passwordProtected };
  }
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (options.visible) state.lastSeenAt = nowMs;
  let deployment = null;
  if (state.awake?.readyAt) deployment = { provisioningState: 'Succeeded' };
  else if (state.awake?.rebuild) deployment = null;
  else if (state.awake) {
    deployment = await readDeployment(config, deps);
    if (deployment?.provisioningState === 'Succeeded') state.awake.readyAt = nowMs;
    else if (!config.freeHosting && wakeFailed(deployment)) {
      await deleteDeployment(config, deps);
      settle(state, nowMs, 'wake-failed');
      deployment = null;
      await saveState(state, deps);
    }
  }
  if (options.visible || state.awake?.readyAt === nowMs) await saveState(state, deps);
  return { ...publicStatus(state, nowMs, deployment, config), configured: true };
}

async function wake(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  requireConfigured(config);
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (state.awake) {
    const deployment = await readDeployment(config, deps);
    if (deployment) return { ...publicStatus(state, nowMs, deployment, config), configured: true };
    settle(state, nowMs, 'missing');
  }
  if (!config.freeHosting && minutesLeft(state, nowMs) < MIN_WAKE_MINUTES) {
    await saveState(state, deps);
    throw new FinetuneControlError(
      'finetune_no_minutes',
      `No fine-tune minutes left today. ${config.dailyMinutes} more arrive at midnight (${config.timeZone}).`,
      409,
      { dailyMinutes: config.dailyMinutes, timeZone: config.timeZone }
    );
  }
  // Count from the request, before Azure starts creating (and billing).
  state.awake = { startedAt: nowMs, lastUsedAt: nowMs };
  await saveState(state, deps);
  try {
    await createDeployment(config, deps);
  } catch (error) {
    settle(state, deps.now(), 'wake-failed');
    await saveState(state, deps);
    throw error;
  }
  return { ...publicStatus(state, nowMs, { provisioningState: 'Creating' }, config), configured: true };
}

async function sleep(reason = 'manual', options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  requireConfigured(config);
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  // Delete first: if Azure refuses, the state still says awake, so the
  // scheduled check keeps trying.
  await deleteDeployment(config, deps);
  if (state.awake) settle(state, nowMs, reason);
  await saveState(state, deps);
  return { ...publicStatus(state, nowMs, null, config), configured: true };
}

// For the chat: is it awake? Only asked when the switch is set up.
async function isAwake(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  const state = await loadState(deps.now(), config, deps);
  return Boolean(state.awake);
}

// Each message answered by the fine-tune restarts the quiet timer.
async function touch(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (!state.awake) return;
  state.awake.lastUsedAt = nowMs;
  await saveState(state, deps);
}

// The first real answer means it's awake, even if Azure's management API is
// slower to say so.
async function markReady(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (!state.awake || state.awake.readyAt || state.awake.rebuild) return;
  state.awake.readyAt = nowMs;
  await saveState(state, deps);
}

// Whether the portal was open and visible in the last 45 seconds (for the
// optional ready notification).
async function seenRecently(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  return Boolean(state.lastSeenAt) && nowMs - Number(state.lastSeenAt) < SEEN_RECENTLY_MS;
}

// After a wake: waits until the fine-tune actually answers (probe), marks it
// ready, then calls notify(minutesLeft) unless the portal was open and
// visible in the last 45 seconds. Stops if it's put back to sleep, and gives
// up after 12 minutes.
async function watchUntilReady({ probe, notify, wait, ...options } = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  const pause = wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const startedMs = deps.now();
  while (deps.now() - startedMs < WATCH_LIMIT_MS) {
    const state = await loadState(deps.now(), config, deps);
    if (!state.awake) return { result: 'asleep' };
    let ready = Boolean(state.awake.readyAt);
    if (!ready) ready = await probe().catch(() => false);
    if (ready) {
      await markReady(deps);
      const latest = await loadState(deps.now(), config, deps);
      const seen = latest.lastSeenAt && deps.now() - Number(latest.lastSeenAt) < SEEN_RECENTLY_MS;
      if (seen) return { result: 'ready', notified: false };
      // Free hosting (Developer) has no minutes to count down, so no number.
      await notify(config.freeHosting ? null : Math.floor(minutesLeft(latest, deps.now())));
      return { result: 'ready', notified: true };
    }
    await pause(WATCH_INTERVAL_MS);
  }
  return { result: 'timeout' };
}

// Every minute: sleep when idle or out of minutes; while asleep, every 15
// minutes, delete any deployment the state doesn't know about. Never wakes
// anything asleep. With free hosting, while awake, freeTick instead.
async function tick(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  if (!config.configured) return { action: 'not-configured' };
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (!state.awake) {
    if (nowMs - Number(state.strayCheckedAt || 0) < STRAY_CHECK_MS) return { action: 'none' };
    state.strayCheckedAt = nowMs;
    const stray = await readDeployment(config, deps);
    if (stray) await deleteDeployment(config, deps);
    await saveState(state, deps);
    return { action: stray ? 'deleted-stray' : 'none' };
  }
  if (config.freeHosting) return freeTick(state, nowMs, config, deps);
  // Still waking: notice when Azure has finished (the quiet minutes start
  // then) or given up. Minutes still count while it's being created.
  if (!state.awake.readyAt) {
    const deployment = await readDeployment(config, deps);
    if (deployment?.provisioningState === 'Succeeded') {
      state.awake.readyAt = nowMs;
      await saveState(state, deps);
    } else if (wakeFailed(deployment)) {
      await deleteDeployment(config, deps);
      settle(state, nowMs, 'wake-failed');
      await saveState(state, deps);
      return { action: 'slept', reason: 'wake-failed' };
    }
  }
  const reason =
    minutesLeft(state, nowMs) <= 0 ? 'out-of-minutes' : idleMinutes(state, nowMs) >= config.idleMinutes ? 'idle' : '';
  if (!reason) return { action: 'none' };
  await deleteDeployment(config, deps);
  settle(state, nowMs, reason);
  await saveState(state, deps);
  return { action: 'slept', reason };
}

// Free hosting, while awake: finish a rebuild, notice when Azure removed the
// deployment, and refresh it during a quiet spell once it's 20 hours old.
// Deleting and creating happen on separate minutes, because Azure can take
// a moment to finish deleting before the same name can be used again.
async function freeTick(state, nowMs, config, deps) {
  const awake = state.awake;
  const rebuildNow = async (action) => {
    await createDeployment(config, deps);
    state.awake = { startedAt: nowMs, lastUsedAt: Number(awake.lastUsedAt || 0) };
    state.checkedAt = nowMs;
    await saveState(state, deps);
    return { action };
  };

  if (awake.rebuild) {
    const existing = await readDeployment(config, deps);
    if (!existing) return rebuildNow('refreshed');
    if (!/^deleting$/i.test(existing.provisioningState)) await deleteDeployment(config, deps);
    return { action: 'waiting' };
  }

  const age = nowMs - Number(awake.startedAt);
  const quiet = idleMinutes(state, nowMs);
  if (awake.readyAt && age >= FREE_REFRESH_AGE_MS && quiet >= FREE_REFRESH_QUIET_MINUTES) {
    await deleteDeployment(config, deps);
    state.awake = { ...awake, rebuild: nowMs };
    delete state.awake.readyAt;
    delete state.awake.missing;
    await saveState(state, deps);
    return { action: 'refreshing' };
  }

  // Right after a wake or rebuild Azure is still creating it, so only check
  // once it has answered, or after 15 minutes.
  const settled = Boolean(awake.readyAt) || nowMs - Number(awake.startedAt) >= 15 * MINUTE;
  const due = awake.missing || nowMs - Number(state.checkedAt || 0) >= FREE_CHECK_MS;
  if (!settled || !due) return { action: 'none' };
  state.checkedAt = nowMs;
  const existing = await readDeployment(config, deps);
  if (existing) {
    if (awake.missing) delete state.awake.missing;
    await saveState(state, deps);
    return { action: 'none' };
  }
  return rebuildNow('rebuilt');
}

// For the chat, with free hosting: Azure said the deployment isn't there, so
// the next scheduled check (within a minute) looks and rebuilds it.
async function noticeMissing(options = {}) {
  const deps = defaultDeps(options);
  const config = controlConfig(deps.env);
  if (!config.freeHosting) return;
  const nowMs = deps.now();
  const state = await loadState(nowMs, config, deps);
  if (!state.awake || state.awake.rebuild || !state.awake.readyAt) return;
  state.awake.missing = nowMs;
  await saveState(state, deps);
}

module.exports = {
  defaultSku,
  noticeMissing,
  MIN_WAKE_MINUTES,
  FinetuneControlError,
  controlConfig,
  deploymentUrl,
  localDate,
  accrue,
  getStatus,
  wake,
  sleep,
  isAwake,
  touch,
  markReady,
  seenRecently,
  watchUntilReady,
  tick
};
