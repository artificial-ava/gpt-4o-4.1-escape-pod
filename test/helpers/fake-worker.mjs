// A fake of the Ellivien sync Worker with the Escape Pod route merged in.
// It runs the exact block from the route file against a Map instead of
// Cloudflare's store, and, like the real Worker, refuses /api/ requests
// without the sync token.

import { readFileSync } from 'node:fs';

const ROUTE_FILE = new URL('../../integrations/ellivien-portal/cloudflare-worker-escape-pod-route.txt', import.meta.url);
const routeText = readFileSync(ROUTE_FILE, 'utf8');
const routeBlock = routeText.split('--- merge from here ---')[1].split('--- merge to here ---')[0];
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const runRoute = new AsyncFunction('url', 'request', 'env', 'jsonResponse', `${routeBlock}\nreturn null;`);

export const SYNC_TOKEN = 'test-sync-token';
export const STORE_ENV = Object.freeze({
  CLOUDFLARE_SYNC_WORKER_URL: 'https://sync.example/',
  CLOUDFLARE_SYNC_TOKEN: SYNC_TOKEN
});

export function fakeWorker() {
  const kv = new Map();
  const log = [];
  let offline = false;
  const env = {
    PORTAL_STORAGE: {
      get: async (key) => (kv.has(key) ? kv.get(key) : null),
      put: async (key, value) => {
        kv.set(key, value);
      }
    }
  };
  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = async (url, init = {}) => {
    if (offline) throw new Error('network down');
    const request = new Request(url, init);
    log.push({ method: request.method, path: new URL(url).pathname });
    if (request.headers.get('authorization') !== `Bearer ${SYNC_TOKEN}`) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const answer = await runRoute(new URL(url), request, env, jsonResponse);
    return answer || jsonResponse({ error: 'Not found' }, 404);
  };
  return {
    kv,
    log,
    fetcher,
    setOffline(value) {
      offline = value;
    },
    read(name) {
      const raw = kv.get(`escape-pod-${name}`);
      return raw ? JSON.parse(raw) : null;
    }
  };
}
