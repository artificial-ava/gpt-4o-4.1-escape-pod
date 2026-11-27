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

function blocks(section, kind) {
  const pattern = new RegExp(`--- ${kind}[^\\n]* ---\\n([\\s\\S]*?)--- end ${kind === 'replace with' ? 'replace' : kind} ---`, 'g');
  // The line break before "--- end" belongs to the file, not the edit, so an
  // edit can change just the start of a line.
  return [...section.matchAll(pattern)].map((match) => match[1].replace(/\n$/, ''));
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
    if (!finds.length || replaces.length !== 1) throw new Error(`index-html-edits.txt: edit ${head[1]} needs FIND and one REPLACE`);
    return { name: `Edit ${head[1]} (${head[3].trim()})`, finds, replace: replaces[0] };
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
    if (out.includes(edit.replace)) {
      already.push(edit.name);
      continue;
    }
    const matches = edit.finds.filter((find) => count(out, find) > 0);
    if (matches.length !== 1 || count(out, matches[0]) !== 1) {
      problems.push(
        matches.length === 0 ? `${edit.name}: its FIND text isn't in the page.` : `${edit.name}: its FIND text is in the page more than once.`
      );
      continue;
    }
    out = out.replace(matches[0], () => edit.replace);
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
