// The Lab and Ellivien's PulseTap: a Lab chat isn't the real companion, so it
// never becomes PulseTap's context, and a PulseTap never lands in a Lab chat.
// PulseTap's own functions are stand-ins here, named as in PulseTap's guide
// (and in its pulsetap-client.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const SCRIPT = readFileSync(new URL('../src/browser/escape-pod.js', import.meta.url), 'utf8');

function fakeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function portal({ current = 'main-1', withPulseTap = true } = {}) {
  const synced = [];
  const added = [];
  const context = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    Date,
    localStorage: fakeStorage(),
    threads: {
      'main-1': { id: 'main-1', messages: [], updated: 100 },
      'main-2': { id: 'main-2', messages: [], updated: 300 },
      'lab-1': { id: 'lab-1', lab: true, messages: [], updated: 900 }
    },
    currentThreadId: current
  };
  if (withPulseTap) {
    context.queuePulseTapContextSync = () => synced.push(context.currentThreadId);
    context.addPulseTapMessageToCurrentThread = (pulseTap) => added.push(pulseTap.threadId || context.currentThreadId);
  }
  vm.runInNewContext(SCRIPT, context);
  // The page calls these by name, so it gets whatever is in the global now.
  const call = (name, ...args) => vm.runInContext(`${name}(...__args)`, Object.assign(context, { __args: args }));
  return { context, synced, added, call };
}

test('in a normal chat, PulseTap saves the chat as usual', () => {
  const p = portal({ current: 'main-1' });
  p.call('queuePulseTapContextSync');
  assert.deepEqual(p.synced, ['main-1']);
});

test('in the Lab, PulseTap keeps the last real chat it saw', () => {
  const p = portal({ current: 'main-1' });
  p.call('queuePulseTapContextSync');
  p.context.currentThreadId = 'lab-1';
  p.call('queuePulseTapContextSync');
  p.call('queuePulseTapContextSync');
  assert.deepEqual(p.synced, ['main-1'], 'nothing from the Lab chat');
  p.context.currentThreadId = 'main-2';
  p.call('queuePulseTapContextSync');
  assert.deepEqual(p.synced, ['main-1', 'main-2']);
});

test('a PulseTap meant for a normal chat goes there, even from the Lab', () => {
  const p = portal({ current: 'lab-1' });
  p.call('addPulseTapMessageToCurrentThread', { id: 'pt1', body: 'hi', threadId: 'main-1' });
  assert.deepEqual(p.added, ['main-1']);
});

test('a PulseTap that would land in a Lab chat goes to the latest normal chat', () => {
  const p = portal({ current: 'main-1' });
  p.call('addPulseTapMessageToCurrentThread', { id: 'pt1', body: 'hi', threadId: 'lab-1' });
  p.context.currentThreadId = 'lab-1';
  p.call('addPulseTapMessageToCurrentThread', { id: 'pt2', body: 'hi' });
  p.call('addPulseTapMessageToCurrentThread', { id: 'pt3', body: 'hi', threadId: 'deleted-chat' });
  assert.deepEqual(p.added, ['main-2', 'main-2', 'main-2'], 'main-2 was used most recently');
});

test('with no normal chat at all, the PulseTap isn’t put in the Lab', () => {
  const p = portal({ current: 'lab-1' });
  delete p.context.threads['main-1'];
  delete p.context.threads['main-2'];
  assert.throws(() => p.call('addPulseTapMessageToCurrentThread', { id: 'pt1', body: 'hi' }), /normal chat/);
  assert.deepEqual(p.added, []);
});

test('stepping in happens once, however often the page redraws', () => {
  const p = portal({ current: 'main-1' });
  const first = p.context.queuePulseTapContextSync;
  p.context.EscapePod.afterRender();
  p.context.EscapePod.afterRender();
  assert.equal(p.context.queuePulseTapContextSync, first);
  p.call('queuePulseTapContextSync');
  assert.deepEqual(p.synced, ['main-1']);
});

test('a portal without PulseTap is left alone', () => {
  const p = portal({ withPulseTap: false });
  assert.equal(p.context.queuePulseTapContextSync, undefined);
  assert.equal(p.context.addPulseTapMessageToCurrentThread, undefined);
});
