// Runs the privacy check (scripts/privacy-check.mjs) on the whole repo.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relative } from 'node:path';
import {
  ROOT,
  WORDS_FILE,
  listFiles,
  readText,
  loadPrivateWords,
  findProblems
} from '../scripts/privacy-check.mjs';

const privateWords = loadPrivateWords();

test('no secret patterns or private words anywhere in the repo', () => {
  const found = [];
  for (const path of listFiles(ROOT)) {
    const text = readText(path);
    if (text === null) continue;
    for (const problem of findProblems(text, privateWords)) {
      found.push(`${relative(ROOT, path)}:${problem.line} — ${problem.what}`);
    }
  }
  assert.deepEqual(found, [], `Remove these before committing:\n${found.join('\n')}`);
});

test('private words are available (required on GitHub, optional on your computer)', (t) => {
  if (privateWords.length > 0) return;
  if (process.env.CI) {
    assert.fail(
      'No private words found. On GitHub, set the PRIVACY_WORDS secret so the privacy check can run.'
    );
  }
  t.skip(`No ${WORDS_FILE} file, so only the built-in patterns were checked.`);
});
