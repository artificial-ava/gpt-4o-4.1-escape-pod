// Streaming route tests. Every engine here is fake: no keys, no network.
// Time limits are shrunk (milliseconds instead of seconds) so tests are quick.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';

const require = createRequire(import.meta.url);
const engines = require('../netlify/functions/_escape-pod/engines.cjs');
const { createReplyStream, readEvents } = require('../netlify/functions/_escape-pod/stream.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');

const AZURE = {
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
};
const BACKUP = {
  AZURE_OPENAI_BACKUP_ENDPOINT: 'https://other-region.example',
  AZURE_OPENAI_BACKUP_API_KEY: 'test-backup-key',
  AZURE_OPENAI_BACKUP_DEPLOYMENT: 'companion-4o-backup'
};
const FINETUNE = {
  AZURE_FINETUNE_ENDPOINT: 'https://finetune-region.example',
  AZURE_FINETUNE_API_KEY: 'test-finetune-key',
  AZURE_FINETUNE_DEPLOYMENT: 'companion-ft'
};
const LOCAL = {
  LOCAL_MODEL_URL: 'https://home-computer.example',
  LOCAL_MODEL_NAME: 'test-local-model',
  LOCAL_MODEL_API_KEY: 'test-local-key'
};
const MESSAGES = [
  { role: 'system', content: 'You are Robin, a test companion.' },
  { role: 'user', content: 'Hello' }
];
const FAST = { pingMs: 20, deadlineMs: 200, hangupWaitMs: 20, hangupSettleMs: 5 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const noWait = async () => {};
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const chunk = (text, extra = {}) =>
  `data: ${JSON.stringify({ model: 'test-model', choices: [{ delta: { content: text }, ...extra }] })}\n\n`;
const finishChunk = `data: ${JSON.stringify({ model: 'test-model', choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`;

// A fake engine that streams `parts`, one every `delayMs`, and notices being
// hung up on (its request signal aborting).
function fakeEngine(answers) {
  const log = { calls: [], hungUp: false };
  const queue = [...answers];
  const fetcher = async (url, init) => {
    const signal = init.signal;
    const call = { url, body: JSON.parse(init.body), headers: init.headers };
    log.calls.push(call);
    signal?.addEventListener('abort', () => {
      log.hungUp = true;
      log.hungUpAt = Date.now();
    });
    const next = queue.shift() || { parts: [chunk('Hi!'), finishChunk, 'data: [DONE]\n\n'] };
    if (next instanceof Response) return next;
    if (next instanceof Error) throw next;
    if (next.neverAnswer) {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        );
      });
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const onAbort = () => {
          try {
            controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          } catch {}
        };
        signal?.addEventListener('abort', onAbort);
        for (const part of next.parts) {
          if (next.delayMs) await sleep(next.delayMs);
          if (signal?.aborted) return;
          controller.enqueue(encoder.encode(part));
        }
        if (next.stallAfter) return; // never closes: a stuck engine
        controller.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  return { fetcher, log };
}

// Reads the whole stream the browser would get.
async function collect(readable) {
  const text = await new Response(readable).text();
  const events = [];
  let pings = 0;
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    if (block.startsWith(':')) {
      pings += 1;
      continue;
    }
    const eventLine = block.split('\n').find((line) => line.startsWith('event: '));
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    events.push({ event: eventLine ? eventLine.slice(7) : 'message', data: JSON.parse(dataLine.slice(6)) });
  }
  const words = events.filter((e) => e.event === 'message').map((e) => e.data.text).join('');
  return { events, pings, words, names: events.map((e) => e.event) };
}

const body = { ...engines.chatBody(MESSAGES, {}), stream: true };

// ── Streaming ──────────────────────────────────────────────────────────────

test('words stream through: who answered, the words, then done', async () => {
  const { fetcher } = fakeEngine([
    { parts: [chunk('Hel'), chunk('lo '), chunk('there'), finishChunk, 'data: [DONE]\n\n'] }
  ]);
  const out = await collect(
    createReplyStream({ target: engines.engineTarget('azure', AZURE), body, fetcher, ...FAST })
  );
  assert.equal(out.words, 'Hello there');
  assert.equal(out.names[0], 'meta');
  assert.deepEqual(out.events[0].data, { engine: 'azure', route: 'primary', deployment: 'companion-4o', model: '' });
  assert.deepEqual(out.events.at(-1), { event: 'done', data: { model: 'test-model', finishReason: 'stop' } });
});

test('the request asks the engine to stream', async () => {
  const { fetcher, log } = fakeEngine([]);
  await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.equal(log.calls[0].body.stream, true);
  assert.equal(log.calls[0].body.model, 'test-local-model');
});

test('a busy Azure is retried, then the backup streams, and meta says so', async () => {
  const { fetcher, log } = fakeEngine([json(503, {}), json(503, {})]);
  const out = await collect(
    createReplyStream({
      target: engines.engineTarget('azure', { ...AZURE, ...BACKUP }),
      body,
      fetcher,
      wait: noWait,
      ...FAST
    })
  );
  assert.equal(log.calls.length, 3);
  assert.equal(out.events[0].data.route, 'backup');
  assert.equal(out.words, 'Hi!');
});

test('pieces of the engine’s stream split mid-line are put back together', async () => {
  const whole = chunk('Split') + chunk(' fine');
  const pieces = [whole.slice(0, 17), whole.slice(17, 40), whole.slice(40), 'data: [DONE]\r\n\r\n'];
  const { fetcher } = fakeEngine([{ parts: pieces }]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('azure', AZURE), body, fetcher, ...FAST }));
  assert.equal(out.words, 'Split fine');
});

// ── Keeping the line open, and the time limit ──────────────────────────────

test('while the engine is reading, "still reading" pings keep the line open', async () => {
  const { fetcher } = fakeEngine([{ delayMs: 90, parts: [chunk('Finally'), 'data: [DONE]\n\n'] }]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.ok(out.pings >= 2, `expected pings, got ${out.pings}`);
  assert.equal(out.words, 'Finally');
});

test('pings stop once words start', async () => {
  const { fetcher } = fakeEngine([
    { delayMs: 40, parts: [chunk('a'), chunk('b'), chunk('c'), chunk('d'), 'data: [DONE]\n\n'] }
  ]);
  const readable = createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST });
  const text = await new Response(readable).text();
  const afterFirstWord = text.slice(text.indexOf('"text"'));
  assert.equal(afterFirstWord.includes(': still reading'), false);
});

test('no words by the time limit: hang up on the engine, then say it took too long', async () => {
  const { fetcher, log } = fakeEngine([{ neverAnswer: true }]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.equal(log.hungUp, true);
  assert.deepEqual(out.names, ['pod-error']);
  assert.equal(out.events[0].data.errorCode, 'reply_timeout');
  assert.equal(out.events[0].data.status, 504);
});

test('words partway at the time limit: hang up, keep the words, mark it cut off', async () => {
  const { fetcher, log } = fakeEngine([
    { delayMs: 60, parts: [chunk('One '), chunk('two '), chunk('three '), chunk('four '), chunk('five ')] }
  ]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.equal(log.hungUp, true);
  assert.ok(out.words.startsWith('One two'));
  assert.equal(out.names.at(-1), 'cut-off');
  assert.equal(out.names.includes('done'), false);
});

test('the hang-up reaches the engine before the browser is told', async () => {
  const { fetcher, log } = fakeEngine([{ neverAnswer: true }]);
  const readable = createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST });
  await new Response(readable).text();
  const endedAt = Date.now();
  assert.ok(log.hungUpAt <= endedAt);
});

test('Stop in the browser hangs up on the engine without an error', async () => {
  const browser = new AbortController();
  const { fetcher, log } = fakeEngine([
    { delayMs: 30, parts: [chunk('Some '), chunk('words '), chunk('more '), chunk('and more')], stallAfter: true }
  ]);
  const readable = createReplyStream({
    target: engines.engineTarget('local', LOCAL),
    body,
    fetcher,
    signal: browser.signal,
    ...FAST,
    deadlineMs: 5000
  });
  setTimeout(() => browser.abort(), 75);
  const out = await collect(readable);
  assert.equal(log.hungUp, true);
  assert.equal(out.names.includes('pod-error'), false);
  assert.ok(out.words.length > 0);
});

// ── Errors before any words ────────────────────────────────────────────────

test('the Mac being off arrives as one clear error, not a broken reply', async () => {
  for (const answer of [new Error('connection refused'), json(502, {})]) {
    const { fetcher } = fakeEngine([answer]);
    const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
    assert.deepEqual(out.names, ['pod-error']);
    assert.equal(out.events[0].data.errorCode, 'local_unreachable');
    assert.equal(out.events[0].data.status, 503);
  }
});

test('a fine-tune still waking up says so', async () => {
  const { fetcher } = fakeEngine([json(404, { error: { code: 'DeploymentNotFound' } })]);
  const out = await collect(
    createReplyStream({ target: engines.engineTarget('finetune', FINETUNE), body, fetcher, ...FAST })
  );
  assert.equal(out.events[0].data.errorCode, 'finetune_waking');
  assert.equal(out.events[0].data.status, 409);
});

test('Azure’s content filter refusal keeps its message and code', async () => {
  const { fetcher } = fakeEngine([
    json(400, { error: { code: 'content_filter', message: 'The response was filtered.' } })
  ]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('azure', AZURE), body, fetcher, ...FAST }));
  assert.deepEqual(out.events[0].data, {
    error: 'The response was filtered.',
    errorCode: 'azure_error',
    status: 400,
    engine: 'azure',
    providerCode: 'content_filter'
  });
});

test('a provider rejecting the Pod’s key arrives as 502, never 401', async () => {
  const { fetcher } = fakeEngine([json(401, { error: { message: 'Access denied' } })]);
  const out = await collect(
    createReplyStream({ target: engines.engineTarget('finetune', FINETUNE), body, fetcher, ...FAST })
  );
  assert.equal(out.events[0].data.status, 502);
});

test('Azure unreachable with no backup: a clear error', async () => {
  const { fetcher } = fakeEngine([new Error('offline'), new Error('offline')]);
  const out = await collect(
    createReplyStream({ target: engines.engineTarget('azure', AZURE), body, fetcher, wait: noWait, ...FAST })
  );
  assert.equal(out.events[0].data.errorCode, 'azure_unreachable');
});

test('a local model error mid-stream never quotes the request back', async () => {
  const error = `data: ${JSON.stringify({ error: { message: 'Bad input; last read: "a private sentence"' } })}\n\n`;
  const { fetcher } = fakeEngine([{ parts: [error] }]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.equal(out.events.at(-1).event, 'pod-error');
  assert.equal(out.events.at(-1).data.error, 'The local model turned the message down: Bad input');
});

test('an error after some words marks the reply cut off', async () => {
  const error = `data: ${JSON.stringify({ error: { message: 'out of memory' } })}\n\n`;
  const { fetcher } = fakeEngine([{ parts: [chunk('Half a '), error] }]);
  const out = await collect(createReplyStream({ target: engines.engineTarget('local', LOCAL), body, fetcher, ...FAST }));
  assert.equal(out.words, 'Half a ');
  assert.equal(out.names.at(-1), 'cut-off');
});

test('the event reader stops at [DONE] and skips anything that isn’t data', async () => {
  const stream = new Response(': comment\n\nevent: x\n' + chunk('a') + 'data: [DONE]\n\n' + chunk('ignored')).body;
  const chunks = [];
  for await (const item of readEvents(stream)) chunks.push(item);
  assert.equal(chunks.length, 1);
});

// ── The route ──────────────────────────────────────────────────────────────

const SECRET = 'test-session-secret';
function sessionToken(secret, expMs = Date.now() + 60000) {
  const payload = Buffer.from(JSON.stringify({ scope: 'companion-portal', iat: Date.now(), exp: expMs })).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}
function request(bodyValue, { token, host = 'portal.example', method = 'POST' } = {}) {
  return new Request(`https://${host}/.netlify/functions/escape-pod-stream`, {
    method,
    headers: { 'Content-Type': 'application/json', host, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(method === 'POST' ? { body: typeof bodyValue === 'string' ? bodyValue : JSON.stringify(bodyValue) } : {})
  });
}

test('the route only takes POST', async () => {
  const response = await handleStream(request(null, { method: 'GET' }), { env: LOCAL });
  assert.equal(response.status, 405);
});

test('with a password set up, a request without a valid sign-in is refused', async () => {
  const env = { ...LOCAL, ESCAPE_POD_ENGINE: 'local', AUTH_SESSION_SECRET: SECRET };
  for (const token of [undefined, 'nonsense', sessionToken('wrong-secret'), sessionToken(SECRET, Date.now() - 1)]) {
    const response = await handleStream(request({ messages: MESSAGES }, { token }), { env });
    assert.equal(response.status, 401);
  }
});

test('a valid sign-in gets a streamed reply', async () => {
  const env = { ...LOCAL, ESCAPE_POD_ENGINE: 'local', AUTH_SESSION_SECRET: SECRET };
  const { fetcher } = fakeEngine([]);
  const response = await handleStream(request({ messages: MESSAGES }, { token: sessionToken(SECRET) }), {
    env,
    fetcher,
    ...FAST
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.equal(response.headers.get('x-escape-pod-engine'), 'local');
  assert.equal((await collect(response.body)).words, 'Hi!');
});

test('the password hash also works as the signing secret, as in the portal', async () => {
  const env = { ...LOCAL, ESCAPE_POD_ENGINE: 'local', AUTH_PASSWORD_HASH: SECRET };
  const { fetcher } = fakeEngine([]);
  const response = await handleStream(request({ messages: MESSAGES }, { token: sessionToken(SECRET) }), {
    env,
    fetcher,
    ...FAST
  });
  assert.equal(response.status, 200);
  await response.body.cancel();
});

test('the local testing shortcut works only on a local address', async () => {
  const env = { ...LOCAL, ESCAPE_POD_ENGINE: 'local', AUTH_SESSION_SECRET: SECRET };
  const { fetcher } = fakeEngine([]);
  const local = await handleStream(
    request({ messages: MESSAGES }, { token: 'local-dev-bypass', host: 'localhost:8888' }),
    { env, fetcher, ...FAST }
  );
  assert.equal(local.status, 200);
  await local.body.cancel();
  const remote = await handleStream(request({ messages: MESSAGES }, { token: 'local-dev-bypass' }), { env });
  assert.equal(remote.status, 401);
});

test('the basic portal (no password set up) is let through, like its own proxy', async () => {
  const { fetcher } = fakeEngine([]);
  const response = await handleStream(request({ messages: MESSAGES }), {
    env: { ...LOCAL, ESCAPE_POD_ENGINE: 'local' },
    fetcher,
    ...FAST
  });
  assert.equal(response.status, 200);
  await response.body.cancel();
});

test('bad requests get a clear 400', async () => {
  const env = { ...LOCAL, ESCAPE_POD_ENGINE: 'local' };
  assert.equal((await handleStream(request('{not json'), { env })).status, 400);
  const noArray = await handleStream(request({ messages: 'hi' }), { env });
  assert.equal(noArray.status, 400);
  assert.equal((await noArray.json()).errorCode, 'invalid_messages');
});

// ── OpenAI (Responses format) ──────────────────────────────────────────────

const portalConfig = require('./fixtures/ellivien/openai-model-config.js');
const OPENAI = { OPENAI_API_KEY: 'test-openai-key', OPENAI_MODEL: 'gpt-4o-2024-11-20', ESCAPE_POD_ENGINE: 'openai' };
const ev = (type, fields = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const openaiWords = (...words) => [
  ev('response.created', { response: { model: 'gpt-4o-2024-11-20', status: 'in_progress' } }),
  ...words.map((delta) => ev('response.output_text.delta', { delta })),
  ev('response.completed', { response: { model: 'gpt-4o-2024-11-20', status: 'completed' } })
];
const openaiOptions = (fetcher) => ({ env: OPENAI, fetcher, buildResponseRequest: portalConfig.buildResponseRequest, wait: noWait, ...FAST });

test('OpenAI streams through the Pod, built exactly as the portal would build it', async () => {
  const { fetcher, log } = fakeEngine([{ parts: openaiWords('Hello ', 'from ', 'OpenAI') }]);
  const response = await handleStream(
    request({ messages: MESSAGES, reasoningEffort: 'medium', verbosity: 'high' }),
    openaiOptions(fetcher)
  );
  const out = await collect(response.body);
  assert.equal(out.words, 'Hello from OpenAI');
  assert.deepEqual(out.events.at(-1), { event: 'done', data: { model: 'gpt-4o-2024-11-20', finishReason: 'stop' } });
  assert.equal(log.calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(log.calls[0].headers.Authorization, 'Bearer test-openai-key');
  const expected = portalConfig.buildResponseRequest({ messages: MESSAGES, reasoningEffort: 'medium', verbosity: 'high' }, OPENAI);
  assert.deepEqual(log.calls[0].body, { ...expected, stream: true });
});

test('OpenAI: stopping at the reply-length limit is reported, with the words kept', async () => {
  const { fetcher } = fakeEngine([
    {
      parts: [
        ev('response.output_text.delta', { delta: 'A long story that' }),
        ev('response.incomplete', {
          response: { model: 'gpt-4o-2024-11-20', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }
        })
      ]
    }
  ]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.words, 'A long story that');
  assert.equal(out.events.at(-1).data.finishReason, 'length');
});

test('OpenAI: a refusal is shown as the reply, as the portal’s own proxy does', async () => {
  const { fetcher } = fakeEngine([
    { parts: [ev('response.refusal.delta', { delta: "I can't help with that." }), ev('response.completed', { response: { status: 'completed' } })] }
  ]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.words, "I can't help with that.");
});

test('OpenAI: a failure before any words arrives as one clear error', async () => {
  for (const failure of [
    ev('response.failed', { response: { error: { code: 'server_error', message: 'The model failed to generate a response.' } } }),
    ev('error', { code: 'rate_limit_exceeded', message: 'Slow down.' })
  ]) {
    const { fetcher } = fakeEngine([{ parts: [failure] }]);
    const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
    assert.deepEqual(out.names, ['meta', 'pod-error']);
    assert.equal(out.events[1].data.engine, 'openai');
    assert.ok(out.events[1].data.providerCode);
  }
});

test('OpenAI: a failure after some words marks the reply cut off', async () => {
  const { fetcher } = fakeEngine([
    { parts: [ev('response.output_text.delta', { delta: 'Half a ' }), ev('error', { message: 'Connection reset' })] }
  ]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.words, 'Half a ');
  assert.equal(out.names.at(-1), 'cut-off');
});

test('OpenAI: a stream that ends without "finished" is not passed off as complete', async () => {
  const { fetcher } = fakeEngine([{ parts: [ev('response.output_text.delta', { delta: 'Partial' })] }]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.names.includes('done'), false);
  assert.equal(out.names.at(-1), 'cut-off');
});

test('OpenAI: busy → wait → one more try, and never a different engine', async () => {
  const { fetcher, log } = fakeEngine([json(429, { error: { message: 'Rate limit' } }), { parts: openaiWords('OK') }]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.words, 'OK');
  assert.equal(log.calls.length, 2);
  assert.ok(log.calls.every((call) => call.url === 'https://api.openai.com/v1/responses'));
});

test('OpenAI: a rejected key is reported as a server problem, not a sign-in problem', async () => {
  const { fetcher } = fakeEngine([json(401, { error: { message: 'Incorrect API key provided' } })]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(out.events[0].data.status, 502);
  assert.equal(out.events[0].data.error, 'Incorrect API key provided');
});

test('OpenAI: the 56-second guard and pings apply too', async () => {
  const { fetcher, log } = fakeEngine([{ neverAnswer: true }]);
  const out = await collect((await handleStream(request({ messages: MESSAGES }), openaiOptions(fetcher))).body);
  assert.equal(log.hungUp, true);
  assert.ok(out.pings >= 2);
  assert.equal(out.events.at(-1).data.errorCode, 'reply_timeout');
});

test('OpenAI without a key names the missing setting before anything is sent', async () => {
  const response = await handleStream(request({ messages: MESSAGES }), { env: { ESCAPE_POD_ENGINE: 'openai' } });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).errorCode, 'openai_not_configured');
});

test('the add-on hook reaches OpenAI too', async () => {
  const { fetcher, log } = fakeEngine([{ parts: openaiWords('Hi') }]);
  const hooks = { prepareMessages: async (messages) => [messages[0], { role: 'system', content: 'Fragment' }, ...messages.slice(1)] };
  await collect((await handleStream(request({ messages: MESSAGES }), { ...openaiOptions(fetcher), hooks })).body);
  assert.equal(log.calls[0].body.input[1].content, 'Fragment');
});

test('missing settings are named before anything is sent', async () => {
  const response = await handleStream(request({ messages: MESSAGES }), { env: { ESCAPE_POD_ENGINE: 'azure' } });
  assert.equal(response.status, 503);
  const data = await response.json();
  assert.equal(data.errorCode, 'azure_not_configured');
  assert.match(data.error, /AZURE_OPENAI_ENDPOINT/);
});

test('the add-on hook’s extra context reaches the engine', async () => {
  const { fetcher, log } = fakeEngine([]);
  const hooks = {
    prepareMessages: async (messages, { engine }) => [
      messages[0],
      { role: 'system', content: `Memory fragment for ${engine}` },
      ...messages.slice(1)
    ]
  };
  const response = await handleStream(request({ messages: MESSAGES }), {
    env: { ...AZURE, ESCAPE_POD_ENGINE: 'azure' },
    fetcher,
    hooks,
    ...FAST
  });
  await collect(response.body);
  assert.equal(log.calls[0].body.messages[1].content, 'Memory fragment for azure');
});

test('if the add-on hook fails, the message is still sent without it', async () => {
  const { fetcher, log } = fakeEngine([]);
  const hooks = {
    prepareMessages: async () => {
      throw new Error('memory store unreachable');
    }
  };
  const response = await handleStream(request({ messages: MESSAGES }), {
    env: { ...AZURE, ESCAPE_POD_ENGINE: 'azure' },
    fetcher,
    hooks,
    ...FAST
  });
  assert.equal((await collect(response.body)).words, 'Hi!');
  assert.deepEqual(log.calls[0].body.messages, MESSAGES);
});

test('the Netlify function file hands every request to the handler', async () => {
  const module = await import('../netlify/functions/escape-pod-stream.mjs');
  assert.equal(typeof module.default, 'function');
  const response = await module.default(request(null, { method: 'GET' }));
  assert.equal(response.status, 405);
});

test('an Azure, fine-tune or local stream that breaks off partway is marked cut off, not finished', async () => {
  const env = {
    ESCAPE_POD_ENGINE: 'azure',
    AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
    AZURE_OPENAI_API_KEY: 'test-azure-key',
    AZURE_OPENAI_DEPLOYMENT: 'companion-4o'
  };
  const broken = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Half a ' } }] })}\n\n`;
  const send = (body) =>
    handleStream(
      new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', host: 'portal.example' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Hi' }] })
      }),
      { env, fetcher: async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }), wait: async () => {}, pingMs: 20, deadlineMs: 2000 }
    ).then((response) => response.text());
  const cut = await send(broken);
  assert.match(cut, /Half a /);
  assert.match(cut, /event: cut-off/);
  assert.doesNotMatch(cut, /event: done/);
  // [DONE] alone (no finish_reason) still counts as finished.
  const done = await send(`${broken}data: [DONE]\n\n`);
  assert.match(done, /event: done/);
  assert.doesNotMatch(done, /cut-off/);
});
