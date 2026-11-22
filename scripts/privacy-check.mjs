// Privacy check: fails if anything personal or secret is in the repo.
//
// Two kinds of checks:
//
// 1. Built-in patterns, safe to publish: private network addresses
//    (*.ts.net, *.workers.dev), Azure fine-tuned model IDs, and common
//    secret-key formats.
//
// 2. Private words (names, places, your own Azure resource names). These
//    can't be written in this file, because this file is public. They're
//    read from either:
//      - `.privacy-words.local` in the repo folder (one word or phrase per
//        line; lines starting with # are notes). Git ignores this file, so
//        it never leaves your computer.
//      - the PRIVACY_WORDS setting (comma-separated), for automated checks
//        on GitHub, stored there as a secret.
//    Words match whole words, with the capitals as written: "Robin" catches
//    the name but not the word "robin". Add a line twice (once lower-case)
//    to catch both.
//
// With no private words available, part 2 is skipped on a personal computer
// (so other people can run the tests) but fails on GitHub's automated checks
// (where CI is set), so the check can't be switched off by accident.
//
// The rules live here; test/privacy-check.test.mjs runs them on the repo and
// test/privacy-rules.test.mjs checks the rules themselves.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORDS_FILE = '.privacy-words.local';

// Folders and files never scanned. The words file holds the words themselves.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.netlify']);
const SKIP_FILES = new Set([WORDS_FILE]);

export const BUILT_IN_PATTERNS = [
  { name: 'Tailscale address (*.ts.net)', pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/i },
  { name: 'Cloudflare worker address (*.workers.dev)', pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/i },
  { name: 'Azure fine-tuned model ID', pattern: /\.ft-[0-9a-f]{32}\b/i },
  { name: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/ },
  { name: 'GitHub token', pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})/ },
  { name: 'Cloudflare-style or Azure-style long secret in a setting',
    pattern: /\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET)\s*=\s*['"]?[A-Za-z0-9+/_-]{32,}/ }
];

export function listFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) files.push(...listFiles(path));
    } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

// Text files only: anything with a zero byte is treated as binary and skipped.
export function readText(path) {
  const buffer = readFileSync(path);
  if (buffer.includes(0)) return null;
  return buffer.toString('utf8');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function loadPrivateWords({ root = ROOT, env = process.env } = {}) {
  const words = [];
  const file = join(root, WORDS_FILE);
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const word = line.trim();
      if (word && !word.startsWith('#')) words.push(word);
    }
  }
  for (const word of String(env.PRIVACY_WORDS || '').split(',')) {
    if (word.trim()) words.push(word.trim());
  }
  return [...new Set(words)];
}

export function wordPattern(word) {
  // Whole word: not glued to letters, digits or underscores on either side.
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(word)}(?![A-Za-z0-9_])`);
}

// Finds problems in one file's text. Reports line numbers, never the private
// word itself, so a failing check doesn't print the word in public logs.
export function findProblems(text, privateWords) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const { name, pattern } of BUILT_IN_PATTERNS) {
      if (pattern.test(line)) problems.push({ line: index + 1, what: name });
    }
    privateWords.forEach((word, wordIndex) => {
      if (wordPattern(word).test(line)) {
        problems.push({ line: index + 1, what: `private word #${wordIndex + 1} from your list` });
      }
    });
  });
  return problems;
}
