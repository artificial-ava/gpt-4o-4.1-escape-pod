// The hooks.cjs example in integrations/memfrags/README.md, run as written
// (only its two MemFrags files are stand-ins). MemFrags won't make its
// fragment store without the Cloudflare settings, so the example must make it
// on first use: a hooks.cjs that fails to load would stop every reply.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const realMemfrags = require('../netlify/functions/_escape-pod/memfrags.cjs');
const matcher = require('./fixtures/memfrags/memory-fragment-utils.cjs');

const GUIDE = readFileSync(new URL('../integrations/memfrags/README.md', import.meta.url), 'utf8');
const EXAMPLE = GUIDE.slice(GUIDE.indexOf('## Connecting it')).match(/```js\n([\s\S]*?)```/)[1];
const LIBRARY = [{ category: 'People', triggers: ['Robin'], definition: 'Robin is the user’s oldest friend.' }];

// Loads the example as Node would load hooks.cjs, with these settings.
function loadExample(env, { loads = [], made = [] } = {}) {
  // MemFrags' own createEllivienCloudflareKvMemoryStore refuses without the
  // two settings, as the real one does.
  const createEllivienCloudflareKvMemoryStore = (options = {}) => {
    if (!env.CLOUDFLARE_SYNC_WORKER_URL || !String(env.CLOUDFLARE_SYNC_TOKEN || '').trim()) {
      throw new Error('The existing Ellivien Cloudflare Worker URL and sync token are required.');
    }
    made.push(options);
    return { load: async () => { loads.push(true); return LIBRARY; } };
  };
  const files = {
    './memfrags.cjs': realMemfrags,
    '../memory-fragment-utils.cjs': matcher,
    '../use-ellivien-cloudflare-kv-store.cjs': { createEllivienCloudflareKvMemoryStore }
  };
  const module = { exports: {} };
  const fakeRequire = (path) => {
    if (!(path in files)) throw new Error(`the example requires an unexpected file: ${path}`);
    return files[path];
  };
  new Function('require', 'module', 'exports', 'process', 'fetch', 'AbortSignal', 'console', EXAMPLE)(
    fakeRequire, module, module.exports, { env }, async () => ({}), AbortSignal, { warn() {} }
  );
  return module.exports;
}

const ask = [
  { role: 'system', content: 'You are a test companion.' },
  { role: 'user', content: 'Have you heard from Robin?' }
];
const SETTINGS = { CLOUDFLARE_SYNC_WORKER_URL: 'https://worker.example', CLOUDFLARE_SYNC_TOKEN: 'test-sync-token' };

test('the guide’s hooks.cjs loads even without the Cloudflare settings, and messages go without fragments', async () => {
  let hooks;
  assert.doesNotThrow(() => { hooks = loadExample({}); });
  assert.equal(hooks.memfrags, true);
  assert.deepEqual(await hooks.prepareMessages(ask, { engine: 'azure' }), ask);
});

test('with the settings, the store is made once, on first use, with a time limit, and fragments are added', async () => {
  const made = [];
  const loads = [];
  const hooks = loadExample(SETTINGS, { made, loads });
  assert.equal(made.length, 0, 'nothing is made while the file loads');
  const first = await hooks.prepareMessages(ask, { engine: 'azure' });
  await hooks.prepareMessages(ask, { engine: 'azure' });
  assert.equal(made.length, 1);
  assert.equal(typeof made[0].fetchImpl, 'function', 'its requests get a time limit');
  assert.equal(loads.length, 2);
  assert.ok(JSON.stringify(first).includes('Robin is the user’s oldest friend.'), 'the fragment is added');
});

test('the Lab’s MemFrags switch turned off leaves fragments out without touching the store', async () => {
  const loads = [];
  const hooks = loadExample(SETTINGS, { loads });
  assert.deepEqual(await hooks.prepareMessages(ask, { engine: 'azure', memfragsOff: true }), ask);
  assert.equal(loads.length, 0);
});
