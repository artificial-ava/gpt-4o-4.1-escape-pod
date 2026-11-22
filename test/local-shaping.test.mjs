// Local-model shaping tests. Made-up conversations only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shapeForLocal, splitTimeSentence, wellFormedText, CONTINUES, NOTES_OPEN } = require(
  '../netlify/functions/_escape-pod/local-shaping.cjs'
);
const engines = require('../netlify/functions/_escape-pod/engines.cjs');

const PROMPT = 'You are Robin, a cheerful test companion.';
const REPLACEMENT = String.fromCharCode(0xfffd);
// The same shape as the Ellivien portal's getLocalTimeContext().
const time = (clock) =>
  `The user’s device currently reports Sunday, November 22, 2026 at ${clock} GMT (Europe/London). ` +
  'It is evening for the user. Treat this as the current local date and time when choosing ' +
  'time-sensitive wording. Do not mention it unless it is relevant.';
const system = (clock) => ({ role: 'system', content: `${PROMPT}\n\n${time(clock)}` });

test('the time sentence is split off the end of the prompt', () => {
  const { prompt, time: found } = splitTimeSentence(`${PROMPT}\n\n${time('6:41 PM')}`);
  assert.equal(prompt, PROMPT);
  assert.equal(found, time('6:41 PM'));
});

test('both apostrophe styles are recognised', () => {
  const straight = `${PROMPT}\n\n${time('6:41 PM').replace('’', "'")}`;
  assert.equal(splitTimeSentence(straight).prompt, PROMPT);
});

test('a prompt that merely mentions the time keeps its words', () => {
  const text = `${PROMPT}\n\nThe user’s device currently reports odd things.\n\nBe kind.`;
  assert.deepEqual(splitTimeSentence(text), { prompt: text, time: '' });
});

test('the time moves into the newest user turn, before its words', () => {
  const shaped = shapeForLocal([
    system('6:41 PM'),
    { role: 'user', content: 'Hi Robin' },
    { role: 'assistant', content: 'Hey!' },
    { role: 'user', content: 'How was your day?' }
  ]);
  assert.deepEqual(shaped[0], { role: 'system', content: PROMPT });
  assert.equal(shaped[1].content, 'Hi Robin');
  assert.equal(shaped[2].content, 'Hey!');
  assert.ok(shaped[3].content.startsWith(NOTES_OPEN));
  assert.ok(shaped[3].content.includes(time('6:41 PM')));
  assert.ok(shaped[3].content.endsWith('How was your day?'));
});

test('two messages a minute apart share everything up to the newest turn', () => {
  const history = [
    { role: 'user', content: 'Hi Robin' },
    { role: 'assistant', content: 'Hey!' }
  ];
  const first = shapeForLocal([system('6:41 PM'), ...history, { role: 'user', content: 'One' }]);
  const second = shapeForLocal([system('6:42 PM'), ...history, { role: 'user', content: 'Two' }]);
  // Before the move, the prompt itself differed, so nothing could be reused.
  assert.deepEqual(first.slice(0, 3), second.slice(0, 3));
});

test('extra system notes from add-ons ride with the newest message too', () => {
  const shaped = shapeForLocal([
    system('6:41 PM'),
    { role: 'system', content: 'Memory fragment: Robin loves lighthouses.' },
    { role: 'user', content: 'Where should we go?' }
  ]);
  assert.equal(shaped.length, 2);
  assert.equal(shaped[0].content, PROMPT);
  assert.ok(shaped[1].content.includes('Memory fragment: Robin loves lighthouses.'));
  assert.ok(shaped[1].content.indexOf(time('6:41 PM')) < shaped[1].content.indexOf('Memory fragment'));
});

test('back-to-back turns from the same side are joined', () => {
  const shaped = shapeForLocal([
    { role: 'system', content: PROMPT },
    { role: 'user', content: 'First thought' },
    { role: 'user', content: 'Second thought' },
    { role: 'assistant', content: 'Reply one' },
    { role: 'assistant', content: 'Reply two' }
  ]);
  assert.deepEqual(shaped.slice(1), [
    { role: 'user', content: 'First thought\n\nSecond thought' },
    { role: 'assistant', content: 'Reply one\n\nReply two' }
  ]);
});

test('a chat that starts with the companion gets a short user turn first', () => {
  const shaped = shapeForLocal([
    { role: 'system', content: PROMPT },
    { role: 'assistant', content: 'Good morning!' },
    { role: 'user', content: 'Morning' }
  ]);
  assert.deepEqual(shaped[1], { role: 'user', content: CONTINUES });
});

test('with no user turn, notes stay with the prompt', () => {
  const shaped = shapeForLocal([system('6:41 PM')]);
  assert.deepEqual(shaped, [{ role: 'system', content: `${PROMPT}\n\n${time('6:41 PM')}` }]);
});

test('Azure gets the messages exactly as the portal sent them', () => {
  const messages = [system('6:41 PM'), { role: 'user', content: 'Hi' }, { role: 'user', content: 'Hello?' }];
  const target = engines.engineTarget('azure', {
    AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
    AZURE_OPENAI_API_KEY: 'k',
    AZURE_OPENAI_DEPLOYMENT: 'd'
  });
  assert.deepEqual(target.prepareBody({ messages }).messages, messages);
});

test('the local engine shapes its messages', () => {
  const target = engines.engineTarget('local', {
    LOCAL_MODEL_URL: 'https://home-computer.example',
    LOCAL_MODEL_NAME: 'm',
    LOCAL_MODEL_API_KEY: 'k'
  });
  const body = target.prepareBody({ messages: [system('6:41 PM'), { role: 'user', content: 'Hi' }] });
  assert.equal(body.messages[0].content, PROMPT);
});

test('half an emoji becomes the replacement character, whole emoji are kept', () => {
  const whole = '😀';
  const halfHigh = 'cut \uD83D';
  const halfLow = '\uDE00 here';
  const json = JSON.stringify({ text: [whole, halfHigh, halfLow] }, wellFormedText);
  assert.deepEqual(JSON.parse(json).text, [whole, `cut ${REPLACEMENT}`, `${REPLACEMENT} here`]);
});

test('the local request body is sent with the half-emoji fix; Azure’s is not changed', () => {
  const messages = [{ role: 'user', content: 'cut \uD83D' }];
  const local = engines.engineTarget('local', {
    LOCAL_MODEL_URL: 'https://home-computer.example',
    LOCAL_MODEL_NAME: 'm',
    LOCAL_MODEL_API_KEY: 'k'
  });
  const sent = JSON.parse(engines.requestInit(local, { messages }).body);
  assert.equal(sent.messages[0].content, `cut ${REPLACEMENT}`);
  const azure = engines.engineTarget('azure', {
    AZURE_OPENAI_ENDPOINT: 'https://main-region.example',
    AZURE_OPENAI_API_KEY: 'k',
    AZURE_OPENAI_DEPLOYMENT: 'd'
  });
  assert.ok(engines.requestInit(azure, { messages }).body.includes('\\ud83d'));
});
