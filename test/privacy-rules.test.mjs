// Checks the privacy rules themselves, with made-up examples.
// Examples are assembled from pieces so this file never trips the real check.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProblems, loadPrivateWords, wordPattern } from '../scripts/privacy-check.mjs';

const what = (text, words = []) => findProblems(text, words).map((p) => p.what);

test('catches private network addresses', () => {
  assert.equal(what('url: https://my-mac.example' + '.ts.net/v1').length, 1);
  assert.equal(what('url: https://sync.someone' + '.workers.dev').length, 1);
});

test('catches an Azure fine-tuned model ID', () => {
  const id = 'gpt-4o-2024-08-06' + '.ft-' + 'a1'.repeat(16) + '-example';
  assert.deepEqual(what(id), ['Azure fine-tuned model ID']);
});

test('catches common secret formats', () => {
  assert.equal(what('key: ' + 'sk-' + 'x'.repeat(30)).length, 1);
  assert.equal(what('token: ' + 'github_' + 'pat_' + 'y'.repeat(30)).length, 1);
  assert.equal(what('AZURE_OPENAI_API_' + 'KEY=' + 'z'.repeat(40)).length, 1);
});

test('leaves ordinary text alone', () => {
  assert.deepEqual(what('Azure keeps gpt-4o until April 2027.'), []);
  assert.deepEqual(what('Set AZURE_OPENAI_API_KEY in Netlify.'), []);
});

test('private words match whole words with their capitals', () => {
  assert.deepEqual(what('Ask Robin about it', ['Robin']), ['private word #1 from your list']);
  assert.deepEqual(what('a robin sang', ['Robin']), []);
  assert.deepEqual(what('Robins and Robinson', ['Robin']), []);
  assert.deepEqual(what('deploy robin-ft now', ['robin-ft']), ['private word #1 from your list']);
});

test('a problem report names the line, never the private word', () => {
  const [problem] = findProblems('line one\nsee Robin', ['Robin']);
  assert.equal(problem.line, 2);
  assert.doesNotMatch(problem.what, /Robin/);
});

test('private words come from the local file and the PRIVACY_WORDS setting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-'));
  writeFileSync(join(dir, '.privacy-words.local'), '# a note\nRobin\n\nrobin-ft\n');
  const words = loadPrivateWords({ root: dir, env: { PRIVACY_WORDS: 'Sam, Robin' } });
  assert.deepEqual(words, ['Robin', 'robin-ft', 'Sam']);
});

test('special characters in a private word are matched literally', () => {
  assert.ok(wordPattern('Sun-Ray').test('the Sun-Ray inbox'));
  assert.ok(!wordPattern('a.b').test('axb'));
});
