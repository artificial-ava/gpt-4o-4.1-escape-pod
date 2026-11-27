// The optional MemFrags connector, with MemFrags' real matcher
// (test/fixtures/memfrags/memory-fragment-utils.cjs, unchanged) and a
// made-up fragment library.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const memfrags = require('./fixtures/memfrags/memory-fragment-utils.cjs');
const { withMemFrags, FRAGMENT_RULES_NOTE } = require('../netlify/functions/_escape-pod/memfrags.cjs');
const { shapeForLocal } = require('../netlify/functions/_escape-pod/local-shaping.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');
const defaultHooks = require('../netlify/functions/_escape-pod/hooks.cjs');

const LIBRARY = [
  { category: 'People', triggers: ['Robin', 'Rob'], definition: 'Robin is the user’s oldest friend.' },
  { category: 'Pets', triggers: ['Sun-Ray'], definition: 'Sun-Ray is the user’s cat.' }
];
const PROMPT = 'You are a warm companion.\n\nThe user’s device currently reports Thursday, 26 November 2026, 9:41 pm.';
const chat = (...turns) => [{ role: 'system', content: PROMPT }, ...turns.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }))];

// MemFrags' own example (examples/openai-compatible.cjs), for comparison.
function memfragsOwnWay(messages) {
  const result = memfrags.buildMemoryFragmentContext(messages, LIBRARY);
  if (!result.used) return messages;
  const output = [...messages];
  const first = output.findIndex((m) => m?.role !== 'system');
  output.splice(first === -1 ? output.length : first, 0, { role: 'system', content: result.systemBlock });
  return output;
}

// ── Optional ───────────────────────────────────────────────────────────────

test('a portal without MemFrags is untouched: the Pod’s own hooks don’t load it', async () => {
  const source = readFileSync(new URL('../netlify/functions/_escape-pod/hooks.cjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /require\(/, 'the hooks file as shipped loads nothing');
  const messages = chat('Hi, how is Robin?');
  for (const engine of ['openai', 'azure', 'finetune', 'local']) {
    assert.equal(await defaultHooks.prepareMessages(messages, { engine }), messages);
  }
});

test('connected but with no MemFrags code or an empty library, nothing changes', () => {
  const messages = chat('Hi, how is Robin?');
  assert.equal(withMemFrags(messages, { engine: 'local', fragments: LIBRARY }), messages);
  assert.equal(withMemFrags(messages, { engine: 'azure', fragments: [], memfrags }), messages);
});

// ── OpenAI, Azure and the fine-tune: exactly MemFrags' way ─────────────────

test('OpenAI, Azure and the fine-tune get exactly what MemFrags’ own proxy code makes', () => {
  for (const messages of [chat('Have you heard from Robin?'), chat('Hello', 'Hi!', 'Sun-Ray and Rob say hi'), chat('Nothing to match here')]) {
    for (const engine of ['openai', 'azure', 'finetune']) {
      assert.deepEqual(withMemFrags(messages, { engine, fragments: LIBRARY, memfrags }), memfragsOwnWay(messages));
    }
  }
});

test('MemFrags’ own rules hold: whole words only, and aliases don’t repeat a fragment', () => {
  const partial = chat('Robinson Crusoe is a good book');
  assert.equal(withMemFrags(partial, { engine: 'azure', fragments: LIBRARY, memfrags }), partial);
  const both = withMemFrags(chat('Robin, or Rob for short'), { engine: 'azure', fragments: LIBRARY, memfrags });
  assert.equal(both[1].content.match(/oldest friend/g).length, 1);
});

// ── The local model: fragments ride with their messages ────────────────────

test('local: a fragment rides with the message that triggered it, with one explanation line', () => {
  const out = withMemFrags(chat('How is Robin doing?'), { engine: 'local', fragments: LIBRARY, memfrags });
  assert.equal(out[1].role, 'system');
  assert.equal(out[1].content, FRAGMENT_RULES_NOTE);
  assert.equal(out[2].content, '[Memory fragment, from the portal (not part of the message), triggered by "Robin":\nRobin is the user’s oldest friend.\n]\n\nHow is Robin doing?');
});

test('local: a fragment stays with its earlier message, and isn’t repeated when mentioned again', () => {
  const out = withMemFrags(chat('How is Robin doing?', 'Robin is well!', 'Tell Rob that Sun-Ray misses him'), {
    engine: 'local',
    fragments: LIBRARY,
    memfrags
  });
  const users = out.filter((m) => m.role === 'user').map((m) => m.content);
  assert.match(users[0], /oldest friend/);
  assert.doesNotMatch(users[1], /oldest friend/, 'already noted with the earlier message');
  assert.match(users[1], /triggered by "Sun-Ray":\nSun-Ray is the user’s cat\./);
});

test('local: after shaping, the explanation line stays at the top; the time moves down', () => {
  const shaped = shapeForLocal(withMemFrags(chat('How is Robin doing?'), { engine: 'local', fragments: LIBRARY, memfrags }));
  assert.equal(shaped[0].role, 'system');
  assert.equal(shaped[0].content, `You are a warm companion.\n\n${FRAGMENT_RULES_NOTE}`);
  assert.doesNotMatch(shaped[0].content, /device currently reports/);
  assert.match(shaped[1].content, /device currently reports[\s\S]*Memory fragment, from the portal[\s\S]*How is Robin doing\?$/);
});

test('local: message after message, the start of the chat stays the same, so the model can reuse it', () => {
  const turns = ['Hi there', 'Hello!', 'How is Robin doing?', 'Robin is well.', 'And Sun-Ray?', 'Sleeping.', 'Any plans tonight?', 'A film, maybe.', 'Good night'];
  const requests = [];
  for (let n = 1; n <= turns.length; n += 2) {
    requests.push(shapeForLocal(withMemFrags(chat(...turns.slice(0, n)), { engine: 'local', fragments: LIBRARY, memfrags })));
  }
  // From the first fragment on, the top never changes again...
  const tops = requests.slice(1).map((r) => r[0].content);
  assert.ok(tops.every((top) => top === tops[0]));
  // ...and everything before the previous exchange is identical each time.
  for (let i = 2; i < requests.length; i += 1) {
    const before = requests[i - 1].slice(0, -2);
    assert.deepEqual(requests[i].slice(0, before.length), before);
  }
});

test('local: no message from the user with any words in it, no fragments (MemFrags’ rule)', () => {
  const messages = [{ role: 'system', content: PROMPT }, { role: 'assistant', content: 'Robin says hi.' }, { role: 'user', content: '   ' }];
  const out = withMemFrags(messages, { engine: 'local', fragments: LIBRARY, memfrags });
  assert.deepEqual(out, [messages[0], { role: 'system', content: FRAGMENT_RULES_NOTE }, ...messages.slice(1)], 'only the fixed explanation line');
});

test('local: the explanation line is there from the first message, so a first fragment never changes the top', () => {
  const before = withMemFrags(chat('Hello'), { engine: 'local', fragments: LIBRARY, memfrags });
  const after = withMemFrags(chat('Hello', 'Hi!', 'How is Robin?'), { engine: 'local', fragments: LIBRARY, memfrags });
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3));
  assert.equal(before[1].content, FRAGMENT_RULES_NOTE);
  assert.match(after.at(-1).content, /triggered by "Robin"/);
});

// ── Through the real stream route ──────────────────────────────────────────

const ENV = {
  ESCAPE_POD_ENGINE: 'local',
  LOCAL_MODEL_URL: 'https://local-model.example',
  LOCAL_MODEL_NAME: 'test-model',
  LOCAL_MODEL_API_KEY: 'k',
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'k',
  AZURE_OPENAI_DEPLOYMENT: 'd'
};
// hooks.cjs connected as integrations/memfrags/README.md shows, with a fake
// store standing in for MemFrags' Cloudflare store.
const connectedHooks = {
  async prepareMessages(messages, { engine, memfragsOff } = {}) {
    if (memfragsOff) return messages;
    const fragments = await (async () => LIBRARY)();
    return withMemFrags(messages, { engine, fragments, memfrags });
  },
  memfrags: true
};

async function sendThrough(engine, extra = {}) {
  let sent = null;
  const fetcher = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };
  const request = new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example' },
    body: JSON.stringify({ messages: chat('How is Robin doing?'), ...extra })
  });
  await (await handleStream(request, { env: { ...ENV, ESCAPE_POD_ENGINE: engine }, fetcher, hooks: connectedHooks, pingMs: 20, deadlineMs: 2000 })).text();
  return sent;
}

test('connected: the local model receives the fragment with its message, the rule at the top', async () => {
  const sent = await sendThrough('local');
  assert.match(sent.messages[0].content, /Memory fragment notes:/);
  assert.match(sent.messages.at(-1).content, /triggered by "Robin":\nRobin is the user’s oldest friend\.[\s\S]*How is Robin doing\?$/);
});

test('connected: Azure receives MemFrags’ own note right after the prompt', async () => {
  const sent = await sendThrough('azure');
  assert.equal(sent.messages[1].role, 'system');
  assert.match(sent.messages[1].content, /^## Relevant Context \(triggered by this conversation\):\nRobin is the user’s oldest friend\./);
});

// ── The Lab's MemFrags switch ──────────────────────────────────────────────

test('the guide’s hooks block skips MemFrags when the switch is off, and tells the Pod it’s connected', () => {
  const guide = readFileSync(new URL('../integrations/memfrags/README.md', import.meta.url), 'utf8');
  assert.match(guide, /async function prepareMessages\(messages, \{ engine, memfragsOff \} = \{\}\) \{\n  \/\/ [^\n]*\n  if \(memfragsOff\) return messages;/);
  assert.match(guide, /module\.exports = \{ prepareMessages, memfrags: true \};/);
});

test('switched off for a Lab reply: no fragment on any engine, and the switch itself isn’t sent on', async () => {
  for (const engine of ['local', 'azure']) {
    const sent = await sendThrough(engine, { memfrags: false });
    assert.doesNotMatch(JSON.stringify(sent.messages), /oldest friend|Memory fragment/, engine);
    assert.equal('memfrags' in sent, false);
  }
  const on = await sendThrough('azure', { memfrags: true });
  assert.match(JSON.stringify(on.messages), /oldest friend/, 'only false turns it off');
});

test('the engine check says whether MemFrags is connected; the Pod’s own hooks say it isn’t', async () => {
  const { handleEngine } = require('../netlify/functions/_escape-pod/engine-handler.cjs');
  const ask = () => new Request('https://portal.example/.netlify/functions/escape-pod-engine', { headers: { host: 'portal.example' } });
  const env = { ESCAPE_POD_ENGINE: 'azure', AZURE_OPENAI_ENDPOINT: 'https://x.example', AZURE_OPENAI_API_KEY: 'k', AZURE_OPENAI_DEPLOYMENT: 'd' };
  assert.equal((await (await handleEngine(ask(), { env, hooks: connectedHooks })).json()).memfrags, true);
  assert.equal((await (await handleEngine(ask(), { env })).json()).memfrags, false);
  assert.equal(defaultHooks.memfrags, undefined);
});
