#!/usr/bin/env node
// A local copy of an Ellivien portal with the Escape Pod installed, for
// looking at it in a real browser. Everything inside the portal is real:
// Ellivien's page, her sign-in, OpenAI proxy and sync proxy, her Cloudflare
// Worker with the Pod's route merged in, and the Pod's own functions. Only
// the outside world is fake: OpenAI, Azure (chat and the fine-tune's
// management API), Cloudflare's store and the local model. Nothing leaves
// this computer and nothing is billed.
//
//   node test/browser/demo-server.mjs <path to an Ellivien portal> [port] [--password-kv | --basic]
//   (DEMO_UNSET=AZURE_FINETUNE_API_KEY,LOCAL_MODEL_URL leaves settings out;
//   DEMO_MEMFRAGS=1 connects MemFrags with a made-up fragment, "Robin")
//
// Password for the Password + KV version: demo
// Point it at a portal folder as it would be deployed, without the Pod (for
// the Password + KV version, its "Password + KV Sync - Activate Later"
// folder). It copies the folder and installs this Pod into the copy, so the
// folder itself is never changed.
// Test words in a message: "busy" (the engine says it's busy), "flexbusy"
// (Flex is busy, for a message sent as Flex), "cut" (the
// reply breaks off partway).
// GET /demo/local-requests lists what the fake local model was sent.
// GET /demo/finetune-low leaves the awake fine-tune with 4 minutes.
// GET /demo/local-offline and /demo/local-online turn the fake local model
// off and on.

import { createServer } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, extname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { applyEdits } from '../../scripts/apply-index-edits.mjs';

const POD = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const [source, portArg, mode = '--password-kv'] = process.argv.slice(2);
if (!source) {
  console.error('Usage: node test/browser/demo-server.mjs <Ellivien portal folder> [port] [--password-kv | --basic]');
  process.exit(1);
}
const PORT = Number(portArg) || 8899;
const PASSWORD_KV = mode !== '--basic';
const READY_MS = Number(process.env.DEMO_READY_MS) || 20000;
const WORD_MS = Number(process.env.DEMO_WORD_MS) || 70;

// ── The portal copy, with the Pod installed as the guide says ──────────────

const portal = mkdtempSync(join(tmpdir(), 'escape-pod-demo-'));
cpSync(source, portal, { recursive: true });
const page = applyEdits(readFileSync(join(portal, 'index.html'), 'utf8'));
if (page.problems.length) throw new Error(page.problems.join('\n'));
writeFileSync(join(portal, 'index.html'), page.html);
cpSync(join(POD, 'src/browser/escape-pod.js'), join(portal, 'escape-pod.js'));
cpSync(join(POD, 'netlify/functions'), join(portal, 'netlify/functions'), { recursive: true });
// DEMO_MEMFRAGS=1: MemFrags connected as integrations/memfrags/README.md
// shows, with MemFrags' real matcher and a made-up library ("Robin").
if (process.env.DEMO_MEMFRAGS) {
  cpSync(join(POD, 'test/fixtures/memfrags/memory-fragment-utils.cjs'), join(portal, 'netlify/functions/memory-fragment-utils.cjs'));
  writeFileSync(
    join(portal, 'netlify/functions/_escape-pod/hooks.cjs'),
    `'use strict';
const { withMemFrags } = require('./memfrags.cjs');
const memfrags = require('../memory-fragment-utils.cjs');
const LIBRARY = [{ category: 'People', triggers: ['Robin'], definition: 'Robin is the user’s oldest friend.' }];
async function prepareMessages(messages, { engine, memfragsOff } = {}) {
  if (memfragsOff) return messages;
  return withMemFrags(messages, { engine, fragments: LIBRARY, memfrags });
}
module.exports = { prepareMessages, memfrags: true };
`
  );
}

// Her Worker with the Pod's route merged in, where the route file says.
let workerModule = null;
if (PASSWORD_KV) {
  const route = readFileSync(join(POD, 'integrations/ellivien-portal/cloudflare-worker-escape-pod-route.txt'), 'utf8')
    .split('--- merge from here ---')[1]
    .split('--- merge to here ---')[0];
  const worker = readFileSync(join(portal, 'cloudflare-worker.js'), 'utf8');
  const anchor = "    try {\n      if (url.pathname === '/api/thread-index') {";
  // A Worker that already has the route (the Pod installed) is used as it is.
  const hasRoute = worker.includes('escapePodMatch');
  if (!hasRoute && !worker.includes(anchor)) throw new Error("Couldn't find where to merge the Worker route");
  const merged = hasRoute ? worker : worker.replace(anchor, `    try {\n${route}\n      if (url.pathname === '/api/thread-index') {`);
  const file = join(portal, 'cloudflare-worker.merged.mjs');
  writeFileSync(file, merged);
  workerModule = (await import(pathToFileURL(file).href)).default;
}

// ── Settings, as Netlify would hold them ───────────────────────────────────

Object.assign(process.env, {
  OPENAI_API_KEY: 'demo-openai-key',
  AZURE_OPENAI_ENDPOINT: 'https://azure-main.demo',
  AZURE_OPENAI_API_KEY: 'demo-azure-key',
  AZURE_OPENAI_DEPLOYMENT: 'gpt-4o',
  AZURE_FINETUNE_ENDPOINT: 'https://azure-finetune.demo',
  AZURE_FINETUNE_API_KEY: 'demo-finetune-key',
  AZURE_FINETUNE_DEPLOYMENT: 'companion-ft',
  LOCAL_MODEL_URL: 'https://local-model.demo',
  LOCAL_MODEL_NAME: 'demo-model',
  LOCAL_MODEL_ENABLED: 'true',
  LOCAL_MODEL_API_KEY: 'demo-local-key',
  ESCAPE_POD_ENGINE: 'openai'
});
if (PASSWORD_KV) {
  Object.assign(process.env, {
    AUTH_PASSWORD_HASH: createHash('sha256').update('demo').digest('hex'),
    AUTH_SESSION_SECRET: 'demo-session-secret',
    CLOUDFLARE_SYNC_WORKER_URL: 'https://sync-worker.demo',
    CLOUDFLARE_SYNC_TOKEN: 'demo-sync-token',
    FINETUNE_TENANT_ID: 'demo-tenant',
    FINETUNE_CLIENT_ID: 'demo-client',
    FINETUNE_CLIENT_SECRET: 'demo-secret',
    FINETUNE_SUBSCRIPTION_ID: 'demo-subscription',
    FINETUNE_RESOURCE_GROUP: 'demo-group',
    FINETUNE_ACCOUNT: 'demo-account',
    FINETUNE_MODEL: 'gpt-4o-2024-08-06.ft-demo'
  });
}

// DEMO_UNSET=NAME,NAME leaves those settings out, to see what a portal
// that's missing them shows.
for (const name of String(process.env.DEMO_UNSET || '').split(',').map((n) => n.trim()).filter(Boolean)) {
  delete process.env[name];
}

// ── The fake outside world ─────────────────────────────────────────────────

const realFetch = globalThis.fetch;
const kv = new Map();
let localOnline = true;
let deployment = null; // { createdAt } while the fine-tune deployment exists

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const lastUser = (messages = []) => String([...messages].reverse().find((m) => m.role === 'user')?.content || '');
const lastUserFromInput = (input = []) => {
  const item = [...input].reverse().find((m) => m.role === 'user');
  if (!item) return '';
  return typeof item.content === 'string' ? item.content : (item.content || []).map((p) => p.text || '').join(' ');
};

function slowStream(pieces, { finish = true } = {}) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      for (const piece of pieces) {
        await sleep(WORD_MS);
        controller.enqueue(encoder.encode(piece));
      }
      if (finish !== 'abrupt') controller.close();
      else controller.close();
    }
  });
}

const words = (text) => text.match(/\S+\s*/g) || [];

function chatAnswer(text, cut) {
  const parts = words(text).map((w) => `data: ${JSON.stringify({ model: 'gpt-4o', choices: [{ delta: { content: w } }] })}\n\n`);
  if (cut) return new Response(slowStream(parts.slice(0, Math.ceil(parts.length / 2))), { headers: { 'Content-Type': 'text/event-stream' } });
  parts.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`, 'data: [DONE]\n\n');
  return new Response(slowStream(parts), { headers: { 'Content-Type': 'text/event-stream' } });
}

const REPLIES = {
  openaiProxy: "Hi! This reply came from OpenAI through Ellivien's own proxy, shown all at once, exactly as her portal always has.",
  openaiStream: 'Hi! This reply came from OpenAI through the Escape Pod, and you watched it arrive word by word.',
  azure: 'Hello from Azure. Same gpt-4o, a different door, and it stays open until April 2027.',
  finetune: "Hello from the fine-tune. It's awake, the minutes are counting, and it will fall asleep on its own after ten quiet minutes.",
  local: 'Hello from the local model. This reply was written on your own computer, and the line below it shows how fast it read the chat and wrote back.'
};

// What llama.cpp sends with its last chunk.
const LOCAL_TIMINGS = { cache_n: 3415, prompt_n: 847, prompt_ms: 3712.4, prompt_per_second: 228.2, predicted_n: 167, predicted_ms: 6203.9, predicted_per_second: 26.9 };

function localAnswer(text) {
  const parts = words(text).map((w) => `data: ${JSON.stringify({ model: 'gemma-4-26b-a4b-it', choices: [{ delta: { content: w } }] })}\n\n`);
  parts.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: LOCAL_TIMINGS })}\n\n`, 'data: [DONE]\n\n');
  return new Response(slowStream(parts), { headers: { 'Content-Type': 'text/event-stream' } });
}

async function fakeOutside(url, init = {}) {
  const u = new URL(url);
  let body = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    // The Azure sign-in sends a form, not JSON.
  }
  if (u.hostname === 'api.openai.com') {
    const said = lastUserFromInput(body.input);
    if (/\bflexbusy\b/i.test(said) && body.service_tier === 'flex') {
      return json(429, { error: { code: 'flex_unavailable', message: 'Flex processing is unavailable right now.' } }, { 'retry-after': '3' });
    }
    if (/\bbusy\b/i.test(said)) return json(429, { error: { code: 'rate_limit_exceeded', message: 'Rate limit reached.' } });
    if (!body.stream) {
      return json(200, { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: REPLIES.openaiProxy }] }] });
    }
    const events = words(REPLIES.openaiStream).map((w) => `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: w })}\n\n`);
    events.push(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { model: 'gpt-4o', status: 'completed' } })}\n\n`);
    return new Response(slowStream(events), { headers: { 'Content-Type': 'text/event-stream' } });
  }
  if (u.hostname === 'azure-main.demo') {
    const said = lastUser(body.messages);
    if (/\bflexbusy\b/i.test(said) && body.service_tier === 'flex') {
      return json(429, { error: { code: '429', message: 'Resource unavailable or rate limited.' } }, { 'retry-after': '3' });
    }
    if (/\bbusy\b/i.test(said)) return json(429, { error: { code: '429', message: 'Requests to the deployment have exceeded the rate limit.' } });
    return chatAnswer(REPLIES.azure, /\bcut\b/i.test(said));
  }
  if (u.hostname === 'azure-finetune.demo') {
    if (!deployment || Date.now() - deployment.createdAt < READY_MS) {
      return json(404, { error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } });
    }
    return chatAnswer(REPLIES.finetune, /\bcut\b/i.test(lastUser(body.messages)));
  }
  if (u.hostname === 'local-model.demo') {
    if (!localOnline) throw new TypeError('fetch failed');
    if (u.pathname === '/v1/models') return json(200, { data: [{ id: 'gemma-4-26b-a4b-it' }] });
    localRequests.push({ at: Date.now(), max_tokens: body.max_tokens, messages: body.messages });
    return localAnswer(REPLIES.local);
  }
  if (u.hostname === 'login.microsoftonline.com') return json(200, { access_token: 'demo-azure-token' });
  if (u.hostname === 'management.azure.com') {
    const method = init.method || 'GET';
    if (method === 'PUT') {
      deployment = { createdAt: Date.now() };
      return json(201, { properties: { provisioningState: 'Creating' } });
    }
    if (method === 'DELETE') {
      deployment = null;
      return json(200, {});
    }
    if (!deployment) return json(404, {});
    return json(200, { properties: { provisioningState: Date.now() - deployment.createdAt >= READY_MS ? 'Succeeded' : 'Creating' } });
  }
  if (u.hostname === 'sync-worker.demo' && workerModule) {
    const env = {
      CLOUDFLARE_SYNC_TOKEN: process.env.CLOUDFLARE_SYNC_TOKEN,
      PORTAL_STORAGE: {
        get: async (k) => (kv.has(k) ? kv.get(k) : null),
        put: async (k, v) => void kv.set(k, v),
        delete: async (k) => void kv.delete(k)
      }
    };
    return workerModule.fetch(new Request(url, init), env);
  }
  return realFetch(url, init);
}

// What the fake local model was sent (GET /demo/local-requests).
const localRequests = [];

globalThis.fetch = async (url, init) => fakeOutside(typeof url === 'string' ? url : url.url, init);

// ── Netlify, roughly: static files and functions ───────────────────────────

const require = createRequire(join(portal, 'netlify/functions/x.js'));
const functions = new Map();
async function loadFunction(name) {
  if (functions.has(name)) return functions.get(name);
  const dir = join(portal, 'netlify/functions');
  let fn = null;
  if (existsSync(join(dir, `${name}.mjs`))) {
    const mod = await import(pathToFileURL(join(dir, `${name}.mjs`)).href);
    fn = mod.default ? { v2: mod.default } : { v1: mod.handler };
  } else if (existsSync(join(dir, `${name}.js`))) {
    fn = { v1: require(join(dir, `${name}.js`)).handler };
  }
  functions.set(name, fn);
  return fn;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/demo/local-offline' || url.pathname === '/demo/local-online') {
      localOnline = url.pathname.endsWith('online');
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ localOnline }));
    }
    if (url.pathname === '/demo/local-requests') {
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(localRequests));
    }
    if (url.pathname === '/demo/finetune-low') {
      const raw = kv.get('escape-pod-finetune');
      const state = raw ? JSON.parse(raw) : null;
      if (state?.awake) {
        state.balance = 4 + (Date.now() - state.awake.startedAt) / 60000;
        kv.set('escape-pod-finetune', JSON.stringify(state));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: Boolean(state?.awake) }));
      return;
    }
    const fnMatch = url.pathname.match(/^\/\.netlify\/functions\/([^/]+)(\/.*)?$/);
    if (fnMatch) {
      const fn = await loadFunction(fnMatch[1]);
      if (!fn) return void res.writeHead(404).end('No such function');
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const headers = { ...req.headers };
      if (fn.v2) {
        const response = await fn.v2(new Request(url, { method: req.method, headers, body }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        return void res.end();
      }
      const result = await fn.v1({
        httpMethod: req.method,
        headers,
        body: body || null,
        path: url.pathname,
        rawUrl: url.href,
        rawQuery: url.search.slice(1),
        queryStringParameters: Object.fromEntries(url.searchParams),
        isBase64Encoded: false
      });
      res.writeHead(result.statusCode || 200, result.headers || {});
      return void res.end(result.body || '');
    }
    const file = join(portal, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(portal) || !existsSync(file) || statSync(file).isDirectory()) return void res.writeHead(404).end('Not found');
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end(String(error.message));
  }
}).listen(PORT, () => {
  console.log(`Escape Pod demo (${PASSWORD_KV ? 'Password + KV' : 'basic'}) at http://localhost:${PORT} from ${portal}`);
});
