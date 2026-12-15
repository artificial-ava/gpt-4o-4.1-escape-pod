#!/usr/bin/env node
// Applies the index.html edits from
// integrations/ellivien-portal/index-html-edits.txt to a portal's page.
//
//   node scripts/apply-index-edits.mjs path/to/index.html
//
// It changes the file only if every edit matches exactly once, so a page that
// has changed since the Pod was written is left alone, with a message saying
// which edit didn't match. Running it twice does nothing the second time.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const EDITS_FILE = new URL('../integrations/ellivien-portal/index-html-edits.txt', import.meta.url);

// Each block with its label: "--- find (with Voice Mode) ---" → label
// "with Voice Mode"; an unlabelled block's label is ''.
function blocks(section, kind) {
  const pattern = new RegExp(`--- ${kind}(?: \\(([^)\\n]*)\\))? ---\\n([\\s\\S]*?)--- end ${kind === 'replace with' ? 'replace' : kind} ---`, 'g');
  // The line break before "--- end" belongs to the file, not the edit, so an
  // edit can change just the start of a line.
  return [...section.matchAll(pattern)].map((match) => ({ label: match[1] || '', text: match[2].replace(/\n$/, '') }));
}

// Which REPLACE goes with each FIND: the one with the same label ("with
// Voice Mode" with "with Voice Mode"), or else the one REPLACE whose label
// names no FIND ("both versions", or no label at all).
function pairUp(number, finds, replaces) {
  const findLabels = new Set(finds.map((find) => find.label).filter(Boolean));
  const shared = replaces.filter((replace) => !findLabels.has(replace.label));
  const paired = finds.map((find) => {
    const own = replaces.find((replace) => replace.label && replace.label === find.label);
    if (own) return own;
    if (shared.length !== 1) throw new Error(`index-html-edits.txt: edit ${number} has no REPLACE for its FIND "${find.label || 'find'}"`);
    return shared[0];
  });
  const unused = replaces.filter((replace) => !paired.includes(replace));
  if (unused.length) throw new Error(`index-html-edits.txt: edit ${number} has a REPLACE no FIND uses ("${unused[0].label}")`);
  return paired.map((replace) => replace.text);
}

// The FIND and REPLACE blocks, read from the edits file itself so the file
// people follow and the script can never disagree.
export function readEdits(text = readFileSync(EDITS_FILE, 'utf8')) {
  const heads = [...text.matchAll(/^EDIT (\d+) of (\d+): (.+)$/gm)];
  const checks = text.indexOf('\nChecks after editing');
  return heads.map((head, index) => {
    const from = head.index;
    const to = index + 1 < heads.length ? heads[index + 1].index : checks === -1 ? text.length : checks;
    const section = text.slice(from, to);
    const finds = blocks(section, 'find');
    const replaces = blocks(section, 'replace with');
    if (!finds.length || !replaces.length) throw new Error(`index-html-edits.txt: edit ${head[1]} needs a FIND and a REPLACE`);
    // replaces[i] goes with finds[i].
    return { name: `Edit ${head[1]} (${head[3].trim()})`, finds: finds.map((find) => find.text), replaces: pairUp(head[1], finds, replaces) };
  });
}

function count(text, part) {
  let n = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) n += 1;
  return n;
}

// → { html, changed, problems, applied, already }. Each edit is checked on
// its own: one already made is left alone, so a page with only the earlier
// edits gets just the new ones. Nothing is changed unless every edit that's
// still needed matches exactly once.
export function applyEdits(html, edits = readEdits()) {
  const problems = [];
  const applied = [];
  const already = [];
  let out = html;
  for (const edit of edits) {
    if (edit.replaces.some((replace) => out.includes(replace))) {
      already.push(edit.name);
      continue;
    }
    const matches = edit.finds.map((find, index) => index).filter((index) => count(out, edit.finds[index]) > 0);
    if (matches.length !== 1 || count(out, edit.finds[matches[0]]) !== 1) {
      problems.push(
        matches.length === 0 ? `${edit.name}: its FIND text isn't in the page.` : `${edit.name}: its FIND text is in the page more than once.`
      );
      continue;
    }
    out = out.replace(edit.finds[matches[0]], () => edit.replaces[matches[0]]);
    applied.push(edit.name);
  }
  if (problems.length) return { html, changed: false, problems, applied: [], already };
  return { html: out, changed: applied.length > 0, problems, applied, already };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/apply-index-edits.mjs path/to/index.html');
    process.exit(1);
  }
  const result = applyEdits(readFileSync(file, 'utf8'));
  if (result.problems.length) {
    console.error(`Nothing was changed in ${file}:\n- ${result.problems.join('\n- ')}`);
    process.exit(1);
  }
  if (result.changed) writeFileSync(file, result.html);
  console.log(
    result.changed
      ? `Applied ${result.applied.length} Escape Pod edit${result.applied.length === 1 ? '' : 's'} to ${file}${result.already.length ? ` (${result.already.length} were already there)` : ''}.`
      : `${file} already has all the Escape Pod edits.`
  );
}
