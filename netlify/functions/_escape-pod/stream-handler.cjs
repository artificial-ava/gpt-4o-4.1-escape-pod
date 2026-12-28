'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the streaming route's work, kept apart from the
 * Netlify function file (escape-pod-stream.mjs) so it can be tested directly.
 *
 * POST { messages, reasoningEffort?, verbosity?, engine?, memfrags?, useFlex? }
 * → a streamed reply from the chosen engine. `useFlex` asks for Flex
 * processing for this one reply, on OpenAI only (engines.requestBody). `memfrags: false` (sent by the Lab's
 * MemFrags switch) skips MemFrags for this one reply; it can only leave
 * context out, never add any. `engine` is the Lab's own choice for one message;
 * it's accepted only on Password + KV portals (the request is already signed
 * in by then) and only for an engine that's set up. OpenAI replies shown all at once keep using the portal's own
 * openai-proxy; the browser sends OpenAI here only for As it's written.
 */

const engines = require('./engines.cjs');
const { createReplyStream } = require('./stream.cjs');
const { isAuthorized, passwordProtected } = require('./auth.cjs');
const { readEngineSetting } = require('./engine-setting.cjs');
const finetune = require('./finetune-control.cjs');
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
  // A wake-up ping, sent by the page while you type, so this function is
  // already running when you send (a function that hasn't run for a while
  // starts cold). It does nothing else.
  if (req.headers.get('x-escape-pod-wake')) return new Response(null, { status: 204 });

  let payload;
  try {
    payload = JSON.parse((await req.text()) || '{}');
  } catch {
    return json(400, { error: 'The request was not valid JSON', errorCode: 'invalid_json' });
  }
  if (!Array.isArray(payload.messages)) {
    return json(400, { error: 'messages must be an array', errorCode: 'invalid_messages' });
  }

  const { engine: labEngine, memfrags: memfragsChoice, ...request } = payload;
  let setting;
  if (labEngine !== undefined) {
    if (!passwordProtected(env)) {
      return json(403, {
        error: "The Lab's engine choice needs the Password + KV version of the portal.",
        errorCode: 'engine_choice_needs_password'
      });
    }
    setting = { engine: String(labEngine), source: 'lab', warning: '' };
  } else {
    setting = await readEngineSetting(env, { fetcher: options.storeFetcher });
  }
  const engine = setting.engine;
  let target;
  try {
    target = engines.engineTarget(engine, env);
  } catch (error) {
    if (error instanceof engines.EngineError) return json(error.statusCode, engines.errorBody(error));
    throw error;
  }

  // The fine-tune only answers while awake. When the switch is set up,
  // an asleep fine-tune gets a clear message instead of an Azure error, and
  // every message restarts its quiet timer.
  let onFinetuneAnswered = options.onFinetuneAnswered;
  let onFinetuneMissing = null;
  if (engine === 'finetune' && finetune.controlConfig(env).configured) {
    const deps = { env, storeFetcher: options.storeFetcher, azureFetcher: options.azureFetcher, now: options.now };
    let awake = true;
    try {
      awake = await finetune.isAwake(deps);
    } catch (error) {
      console.warn(`[escape-pod] fine-tune state unreadable, sending anyway: ${error.message}`);
    }
    if (!awake && finetune.controlConfig(env).freeHosting) {
      // Free hosting (Developer): nothing bills by the hour, so a message
      // wakes it instead of asking for a tap.
      try {
        await finetune.wake(deps);
      } catch (error) {
        if (error instanceof finetune.FinetuneControlError) {
          return json(error.statusCode, {
            error: error.message,
            errorCode: error.code,
            engine: 'finetune',
            ...(error.params ? { params: error.params } : {})
          });
        }
        throw error;
      }
      return json(409, {
        error: 'The fine-tune is still waking up (it takes a few minutes). Try again in a moment.',
        errorCode: 'finetune_waking',
        engine: 'finetune'
      });
    }
    if (!awake) {
      return json(409, {
        error: 'The fine-tune is asleep. Tap Wake above the message box, then send again.',
        errorCode: 'finetune_asleep',
        engine: 'finetune'
      });
    }
    await finetune.touch(deps).catch((error) => {
      console.warn(`[escape-pod] fine-tune activity not recorded: ${error.message}`);
    });
    onFinetuneAnswered = () => finetune.markReady(deps);
    onFinetuneMissing = () => finetune.noticeMissing(deps);
  }

  let messages = payload.messages;
  try {
    const prepared = await hooks.prepareMessages(messages, { engine, memfragsOff: memfragsChoice === false });
    if (Array.isArray(prepared)) messages = prepared;
    else console.warn('[escape-pod] hooks.prepareMessages did not return an array; sending without it');
  } catch (error) {
    console.warn(`[escape-pod] add-on context skipped: ${error.message}`);
  }

  let body;
  try {
    body = {
      ...engines.requestBody(target, { ...request, messages }, env, {
        buildResponseRequest: options.buildResponseRequest,
        getModelConfig: options.getModelConfig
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
    onFinetuneAnswered,
    onFinetuneMissing,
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
