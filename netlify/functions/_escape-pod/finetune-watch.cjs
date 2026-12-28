'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the optional "awake" notification for the fine-tune.
 *
 * Only for portals that already have Ellivien's PulseTap
 * (github.com/ellivien/ellivien-pulsetap). It uses PulseTap's own pieces from
 * netlify/functions/pulsetap-common.cjs, so nothing about PulseTap changes:
 *   getPulseTapStore            PulseTap's saved data, opened its own way
 *   getPulseTapSubscriptions    the phones and browsers subscribed to it
 *   sendPulseTapNotification    its sender, with its keys (PULSETAP_VAPID_*)
 *   deletePulseTapSubscription  removes a subscription that has expired
 *                               (404/410), as PulseTap itself does
 * The notice isn't added to PulseTap's inbox and doesn't touch its delivery
 * record: it's a status notice, not something the companion chose to say.
 * Its title uses PulseTap's own PULSETAP_COMPANION_NAME.
 *
 * After a wake, escape-pod-finetune.mjs starts the background function
 * escape-pod-finetune-watch-background.mjs with a short-lived pass signed by
 * the portal's sign-in secret. The watcher sends the fine-tune a one-token
 * test message every 15 seconds for up to 12 minutes. Once it answers, the
 * notice goes to every subscribed device, unless the portal was open and
 * visible in the last 45 seconds.
 *
 * Without PulseTap (or its keys), the watcher isn't started and nothing
 * else changes.
 */

const engines = require('./engines.cjs');
const control = require('./finetune-control.cjs');
const { createPass, verifyPass, passwordProtected } = require('./auth.cjs');

const PASS_SCOPE = 'escape-pod-finetune-watch';
const PASS_HEADER = 'x-escape-pod-pass';
const PASS_TTL_MS = 2 * 60 * 1000;
const WATCH_FUNCTION = '/.netlify/functions/escape-pod-finetune-watch-background';
const NOTICE_TAG = 'escape-pod-finetune-ready';

// PulseTap's shared file, if PulseTap is installed in this portal. The path
// is written out in full so that Netlify's packager sees it and includes the
// file (and web-push) with the watcher. A portal without PulseTap gets null.
function loadPulseTap(options = {}) {
  if (options.pulsetap) return options.pulsetap;
  try {
    return require('../pulsetap-common.cjs');
  } catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND' && String(error.message).includes('pulsetap-common')) return null;
    throw error;
  }
}

// PulseTap is installed, has its keys, and the portal has a password (the
// fine-tune switch already needs one).
function pulseTapReady(env = process.env, options = {}) {
  const keys = String(env.PULSETAP_VAPID_PUBLIC_KEY || '').trim() && String(env.PULSETAP_VAPID_PRIVATE_KEY || '').trim();
  if (!keys || !passwordProtected(env)) return false;
  try {
    return Boolean(loadPulseTap(options));
  } catch (error) {
    console.warn('[escape-pod] PulseTap found but could not be loaded:', error.message);
    return false;
  }
}

// Starts the watcher on this same site after a wake. Never throws.
async function startWatcher(req, options = {}) {
  const env = options.env || process.env;
  if (!pulseTapReady(env, options)) return false;
  const fetcher = options.watchFetcher || fetch;
  try {
    const origin = new URL(req.url).origin;
    await fetcher(`${origin}${WATCH_FUNCTION}`, {
      method: 'POST',
      headers: { [PASS_HEADER]: createPass(PASS_SCOPE, PASS_TTL_MS, env) },
      signal: AbortSignal.timeout(5000)
    });
    return true;
  } catch (error) {
    console.warn('[escape-pod] could not start the fine-tune ready watcher:', error.message);
    return false;
  }
}

// A one-token request straight to the fine-tune: true once it answers.
// While it's still waking, Azure answers "not found".
async function probeFinetune(env, fetcher) {
  const target = engines.engineTarget('finetune', env);
  const response = await fetcher(target.url, {
    method: 'POST',
    headers: target.headers,
    body: JSON.stringify({ messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    signal: AbortSignal.timeout(15000)
  });
  if (response.body && typeof response.body.cancel === 'function') await response.body.cancel().catch(() => {});
  return response.ok;
}

function readyNotice(minutesLeft, env = process.env) {
  const name = String(env.PULSETAP_COMPANION_NAME || '').trim();
  // null: free hosting (a GPT-4.1 fine-tune on Developer), with no minutes.
  const minutes = minutesLeft == null ? null : Math.max(0, Math.floor(Number(minutesLeft) || 0));
  return {
    title: name ? `${name} is awake` : 'The fine-tune is awake',
    body: minutes == null ? 'Ready to talk' : `Ready to talk · ${minutes === 1 ? '1 min' : `${minutes} min`} left`,
    url: '/',
    tag: NOTICE_TAG,
    timestamp: Date.now(),
    data: { kind: NOTICE_TAG }
  };
}

// Sends the notice to every subscribed device, the way PulseTap sends its
// own, and removes subscriptions that have expired.
async function notifyReady(pulsetap, event, minutesLeft, env = process.env) {
  const store = pulsetap.getPulseTapStore(event);
  const subscriptions = await pulsetap.getPulseTapSubscriptions(store);
  if (!subscriptions.length) return { sent: 0, attempted: 0 };
  const notice = readyNotice(minutesLeft, env);
  const results = await Promise.allSettled(subscriptions.map((subscription) => pulsetap.sendPulseTapNotification(subscription, notice)));
  const stale = [];
  results.forEach((result, index) => {
    if (result.status !== 'rejected') return;
    const status = Number(result.reason && result.reason.statusCode) || 0;
    if (status === 404 || status === 410) stale.push(pulsetap.deletePulseTapSubscription(store, subscriptions[index] && subscriptions[index].endpoint));
    else console.warn('[escape-pod] ready notice not delivered:', status || (result.reason && result.reason.message));
  });
  await Promise.all(stale);
  return { sent: results.filter((result) => result.status === 'fulfilled').length, attempted: subscriptions.length, removed: stale.length };
}

function header(event, name) {
  const headers = (event && event.headers) || {};
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : '';
}

/*
   The background function's work. `event` is the request as Netlify hands
   it to an exports.handler function (the same kind PulseTap's own functions
   are, so its store opens the same way). Always answers 200: Netlify retries
   a background function that fails, and a retry would start another round
   of test messages.
*/
async function runWatch(event, options = {}) {
  const env = options.env || process.env;
  const done = (body, statusCode = 200) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!verifyPass(header(event, PASS_HEADER), PASS_SCOPE, env)) return done({ error: 'Unauthorized' }, 401);
  let pulsetap;
  try {
    pulsetap = pulseTapReady(env, options) ? loadPulseTap(options) : null;
  } catch {
    pulsetap = null;
  }
  if (!pulsetap) return done({ result: 'no-pulsetap' });
  const fetcher = options.fetcher || fetch;
  try {
    const result = await control.watchUntilReady({
      env,
      azureFetcher: options.azureFetcher,
      storeFetcher: options.storeFetcher,
      now: options.now,
      wait: options.wait,
      probe: () => probeFinetune(env, fetcher),
      notify: (minutesLeft) => notifyReady(pulsetap, event, minutesLeft, env)
    });
    console.log('[escape-pod] fine-tune ready watcher:', JSON.stringify(result));
    return done(result);
  } catch (error) {
    console.error('[escape-pod] fine-tune ready watcher failed:', error.message);
    return done({ result: 'failed' });
  }
}

module.exports = { PASS_HEADER, PASS_SCOPE, WATCH_FUNCTION, pulseTapReady, startWatcher, probeFinetune, readyNotice, notifyReady, runWatch };
