// Saved messages can carry the portal's own notes: Ellivien's Password + KV
// page saves a timestamp on each message, and the Lab saves speed-test and
// setup notes on replies. OpenAI refuses anything but role and content
// ("Unknown parameter: 'input[1].timestamp'"), so every request carries only
// who said it and what was said, and the saved chat keeps its notes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engines = require('../netlify/functions/_escape-pod/engines.cjs');
const { handleStream } = require('../netlify/functions/_escape-pod/stream-handler.cjs');
const portalConfig = require('./fixtures/ellivien/openai-model-config.js');
const withPortal = { buildResponseRequest: portalConfig.buildResponseRequest, getModelConfig: portalConfig.getModelConfig };
const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');

const OPENAI = { OPENAI_API_KEY: 'test-openai-key', OPENAI_MODEL: 'gpt-5.6-sol', ESCAPE_POD_ENGINE: 'openai' };
const AZURE = {
  AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
  AZURE_OPENAI_API_KEY: 'test-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'companion-test',
  OPENAI_MODEL: 'gpt-5.6-sol'
};
const LOCAL = {
  LOCAL_MODEL_ENABLED: 'true',
  LOCAL_MODEL_URL: 'https://home-computer.example',
  LOCAL_MODEL_NAME: 'test-local-model',
  LOCAL_MODEL_API_KEY: 'test-local-key'
};

// A chat as the Password + KV page saves it, with a Lab reply's notes.
const savedChat = () => [
  { role: 'system', content: 'You are Robin, a test companion.' },
  { role: 'user', content: 'Hi', timestamp: '2026-12-28T10:00:00.000Z' },
  {
    role: 'assistant',
    content: 'Hello!',
    timestamp: '2026-12-28T10:00:02.000Z',
    speedTest: { firstWordMs: 800, totalMs: 2400, engine: 'openai' },
    labSetup: { engine: 'openai', model: 'gpt-5.6-sol' }
  },
  { role: 'user', content: [{ type: 'input_text', text: 'And now?' }], timestamp: '2026-12-28T10:01:00.000Z' }
];
const whoAndWhat = (list) => list.map(({ role, content }) => ({ role, content }));
const plain = (value) => JSON.parse(JSON.stringify(value));

test('every engine’s request carries only role and content; the saved messages are untouched', () => {
  const chat = savedChat();
  const openai = engines.requestBody(engines.engineTarget('openai', OPENAI), { messages: chat }, OPENAI, withPortal);
  assert.deepEqual(openai.input, whoAndWhat(chat));
  const azure = engines.requestBody(engines.engineTarget('azure', AZURE), { messages: chat }, AZURE, withPortal);
  assert.deepEqual(azure.messages, whoAndWhat(chat));
  const local = engines.requestBody(engines.engineTarget('local', LOCAL), { messages: chat }, LOCAL);
  assert.deepEqual(local.messages, whoAndWhat(chat));
  // The local model's own layout keeps it that way.
  const sent = JSON.parse(engines.requestInit(engines.engineTarget('local', LOCAL), local).body);
  assert.ok(sent.messages.every((message) => Object.keys(message).every((key) => key === 'role' || key === 'content')));
  assert.deepEqual(chat, savedChat(), 'nothing taken off the saved chat');
  assert.deepEqual(chat[3].content, [{ type: 'input_text', text: 'And now?' }], 'content in parts is kept whole');
});

test('the stream route: OpenAI gets only role and content, even if the page sent more', async () => {
  const bodies = [];
  const fetcher = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    const ev = (type, fields = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
    return new Response(ev('response.output_text.delta', { delta: 'Hi' }) + ev('response.completed', { response: { status: 'completed' } }), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };
  const request = new Request('https://portal.example/.netlify/functions/escape-pod-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', host: 'portal.example' },
    body: JSON.stringify({ messages: savedChat() })
  });
  const response = await handleStream(request, { env: OPENAI, fetcher, ...withPortal, pingMs: 20, deadlineMs: 2000 });
  await response.text();
  assert.deepEqual(bodies[0].input, whoAndWhat(savedChat()));
});

// ── The browser ────────────────────────────────────────────────────────────

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function loadPod(engineId) {
  const sent = { proxy: [], stream: [] };
  const fetch = async (url, init = {}) => {
    if (url.startsWith('/.netlify/functions/escape-pod-engine')) {
      return json(200, { engine: engineId, source: 'saved', canSwitch: true, engines: { openai: { configured: true }, azure: { configured: true }, local: { configured: false } } });
    }
    if (url === '/.netlify/functions/openai-proxy') {
      sent.proxy.push(JSON.parse(init.body));
      return json(200, { message: 'From her proxy' });
    }
    if (url === '/.netlify/functions/escape-pod-stream') {
      sent.stream.push(JSON.parse(init.body));
      return new Response(`event: done\ndata: {}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    throw new Error(`unexpected ${url}`);
  };
  const context = { console, setTimeout, clearTimeout, TextDecoder, Date, Math, fetch, localStorage: { getItem: () => null, setItem() {} } };
  vm.runInNewContext(SCRIPT, context);
  return { pod: context.EscapePod, sent };
}

const replyOptions = (messages) => ({
  messages,
  reasoningEffort: 'medium',
  verbosity: 'high',
  typing: { remove() {} },
  container: { children: [], appendChild(node) { this.children.push(node); } },
  document: { createElement: () => ({ className: '', innerHTML: '', textContent: '', setAttribute() {}, remove() {} }) },
  render: (t) => t
});

test('the page sends only role and content to Ellivien’s proxy and to the stream route; its saved chat keeps its notes', async () => {
  const proxyPod = loadPod('openai');
  const chat = savedChat();
  await proxyPod.pod.getReply(replyOptions(chat));
  assert.deepEqual(proxyPod.sent.proxy[0].messages, whoAndWhat(savedChat()));
  const streamPod = loadPod('azure');
  await streamPod.pod.getReply(replyOptions(chat)).catch(() => {}); // the fake stream sends no words
  assert.deepEqual(streamPod.sent.stream[0].messages, whoAndWhat(savedChat()));
  assert.deepEqual(chat, savedChat(), 'the saved chat still has its timestamps and Lab notes');
});

test('sendable() keeps who and what, and leaves anything odd for the server to refuse', () => {
  const { sendable } = loadPod('openai').pod._internals;
  assert.deepEqual(plain(sendable(savedChat())), whoAndWhat(savedChat()));
  assert.deepEqual(plain(sendable(undefined)), []);
});
