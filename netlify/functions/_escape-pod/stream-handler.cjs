'use strict';

/**
 * GPT-4o Escape Pod — the streaming route's work, kept apart from the
 * Netlify function file (escape-pod-stream.mjs) so it can be tested directly.
 *
 * POST { messages, reasoningEffort?, verbosity? } → a streamed reply from the
 * chosen engine. OpenAI replies shown all at once keep using the portal's own
 * openai-proxy; the browser sends OpenAI here only for As it's written.
 */

const engines = require('./engines.cjs');
const { createReplyStream } = require('./stream.cjs');
const { isAuthorized } = require('./auth.cjs');
const { readEngineSetting } = require('./engine-setting.cjs');
const defaultHooks = require('./hooks.cjs');

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
  });
}

async function handleStream(req, options = {}) {
  const env = options.env || process.env;
  const hooks = options.hooks || defaultHooks;

  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!isAuthorized(req, env)) {
    return json(401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
  }

  let payload;
  try {
    payload = JSON.parse((await req.text()) || '{}');
  } catch {
    return json(400, { error: 'The request was not valid JSON', errorCode: 'invalid_json' });
  }
  if (!Array.isArray(payload.messages)) {
    return json(400, { error: 'messages must be an array', errorCode: 'invalid_messages' });
  }

  const setting = await readEngineSetting(env, { fetcher: options.storeFetcher });
  const engine = setting.engine;
  let target;
  try {
    target = engines.engineTarget(engine, env);
  } catch (error) {
    if (error instanceof engines.EngineError) return json(error.statusCode, engines.errorBody(error));
    throw error;
  }

  let messages = payload.messages;
  try {
    const prepared = await hooks.prepareMessages(messages, { engine });
    if (Array.isArray(prepared)) messages = prepared;
    else console.warn('[escape-pod] hooks.prepareMessages did not return an array; sending without it');
  } catch (error) {
    console.warn(`[escape-pod] add-on context skipped: ${error.message}`);
  }

  let body;
  try {
    body = {
      ...engines.requestBody(target, { ...payload, messages }, env, {
        buildResponseRequest: options.buildResponseRequest
      }),
      stream: true
    };
  } catch (error) {
    if (error instanceof engines.EngineError) return json(error.statusCode, engines.errorBody(error));
    throw error;
  }
  const stream = createReplyStream({
    target,
    body,
    signal: req.signal,
    fetcher: options.fetcher,
    wait: options.wait,
    onFinetuneAnswered: options.onFinetuneAnswered,
    pingMs: options.pingMs,
    deadlineMs: options.deadlineMs,
    hangupWaitMs: options.hangupWaitMs,
    hangupSettleMs: options.hangupSettleMs
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Escape-Pod-Engine': engine,
      'X-Escape-Pod-Engine-Source': setting.source,
      ...(setting.warning ? { 'X-Escape-Pod-Warning': setting.warning } : {})
    }
  });
}

module.exports = { handleStream };
