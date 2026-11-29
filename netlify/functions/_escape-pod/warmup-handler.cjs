'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — local-model warm-ups (escape-pod-local-warmup.mjs).
 *
 * A local model can skip re-reading the start of a request that matches the
 * one before it. A warm-up uses that: right after each reply, and when a chat
 * is opened, the page sends the chat so far (the window the next message will
 * get) and asks for a single token. The model reads it while you read and
 * type, so when you send, only your new words and the notes that change are
 * left to read.
 *
 * POST { messages, engine?, memfrags? } — the same as a real message without
 * the new one. It goes through the same steps as a real local-model message
 * (hooks.cjs, so MemFrags fragments ride along; then local-shaping.cjs, with
 * the notes that change left out), so it ends exactly where the next real
 * message will begin.
 *
 * A warm-up must never hold up a real message. A local model server set to
 * one request at a time (llama.cpp's -np 1) finishes one before starting the
 * next, and only stops one when its connection closes. So the answer is a
 * stream: when the page gives up on a warm-up (you switched chats), the
 * stream is cancelled and so is the request to the model, which streams too,
 * so the model notices while it's still reading. Whatever it already read
 * stays saved for the real message. The page lets a warm-up for the chat
 * you're sending in finish, since the message needs that same reading.
 *
 * Answers 200 { warmed, reason? } in every case but a bad request or a
 * signed-out one: a warm-up is only a head start, and failing changes nothing.
 */

const engines = require('./engines.cjs');
const { isAuthorized, passwordProtected } = require('./auth.cjs');
const { readEngineSetting } = require('./engine-setting.cjs');
const defaultHooks = require('./hooks.cjs');

const WARMUP_TIMEOUT_MS = 55000;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
  });
}

async function handleWarmup(req, options = {}) {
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

  // Which engine the next message will go to: the Lab's own choice (Password
  // + KV portals), otherwise the saved one. Only the local model warms up.
  let engine;
  if (payload.engine !== undefined && passwordProtected(env)) engine = String(payload.engine);
  else engine = (await readEngineSetting(env, { fetcher: options.storeFetcher })).engine;
  if (engine !== 'local') return json(200, { warmed: false, reason: 'not_local' });

  let target;
  try {
    target = engines.engineTarget('local', env);
  } catch (error) {
    if (error instanceof engines.EngineError) return json(200, { warmed: false, reason: error.code });
    throw error;
  }

  let messages = payload.messages;
  try {
    const prepared = await hooks.prepareMessages(messages, {
      engine: 'local',
      memfragsOff: payload.memfrags === false
    });
    if (Array.isArray(prepared)) messages = prepared;
  } catch (error) {
    console.warn(`[escape-pod] warm-up add-on context skipped: ${error.message}`);
  }

  const body = {
    ...engines.requestBody(target, { messages }, env),
    max_tokens: 1,
    stream: true,
    escapePodWarmup: true
  };

  const controller = new AbortController();
  const stop = () => controller.abort();
  if (req.signal?.aborted) stop();
  else req.signal?.addEventListener?.('abort', stop, { once: true });
  const timer = setTimeout(stop, options.timeoutMs ?? WARMUP_TIMEOUT_MS);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(out) {
      let result;
      try {
        const { response } = await engines.sendChat(target, body, {
          fetcher: options.fetcher,
          signal: controller.signal
        });
        await response.text();
        result = response.ok ? { warmed: true } : { warmed: false, reason: `http_${response.status}` };
      } catch {
        result = { warmed: false, reason: controller.signal.aborted ? 'cancelled' : 'unreachable' };
      }
      clearTimeout(timer);
      if (controller.signal.aborted) result = { warmed: false, reason: 'cancelled' };
      try {
        out.enqueue(encoder.encode(JSON.stringify(result)));
        out.close();
      } catch {
        // The page already left.
      }
    },
    cancel() {
      stop();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

module.exports = { handleWarmup, WARMUP_TIMEOUT_MS };
