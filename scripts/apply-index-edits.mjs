#!/usr/bin/env node
// Applies the three index.html edits from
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
const MARK = 'window.EscapePod.getReply(';

function between(text, start, end) {
  const from = text.indexOf(start);
  if (from === -1) throw new Error(`index-html-edits.txt is missing "${start}"`);
  const to = text.indexOf(end, from + start.length);
  if (to === -1) throw new Error(`index-html-edits.txt is missing "${end}" after "${start}"`);
  return text.slice(from + start.length + 1, to);
}

// The FIND and REPLACE blocks, read from the edits file itself so the file
// people follow and the script can never disagree.
export function readEdits(text = readFileSync(EDITS_FILE, 'utf8')) {
  const one = text.slice(text.indexOf('EDIT 1 of 3'), text.indexOf('EDIT 2 of 3'));
  const two = text.slice(text.indexOf('EDIT 2 of 3'), text.indexOf('EDIT 3 of 3'));
  const three = text.slice(text.indexOf('EDIT 3 of 3'), text.indexOf('Checks after editing'));
  return [
    {
      name: 'Edit 1 (get each reply from the Escape Pod)',
      finds: [
        between(one, '--- find (basic version) ---', '--- end find ---'),
        between(one, '--- find (Password + KV version) ---', '--- end find ---')
      ],
      replace: between(one, '--- replace with (both versions) ---', '--- end replace ---')
    },
    {
      name: 'Edit 2 (say what went wrong)',
      finds: [between(two, '--- find ---', '--- end find ---')],
      replace: between(two, '--- replace with ---', '--- end replace ---')
    },
    {
      name: 'Edit 3 (load the Escape Pod)',
      finds: [between(three, '--- find ---', '--- end find ---')],
      replace: between(three, '--- replace with ---', '--- end replace ---')
    }
  ];
}

function count(text, part) {
  let n = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) n += 1;
  return n;
}

// → { html, changed, problems }
export function applyEdits(html, edits = readEdits()) {
  if (html.includes(MARK)) return { html, changed: false, problems: [] };
  const problems = [];
  let out = html;
  for (const edit of edits) {
    const matches = edit.finds.filter((find) => count(out, find) > 0);
    if (matches.length !== 1 || count(out, matches[0]) !== 1) {
      problems.push(
        matches.length === 0
          ? `${edit.name}: its FIND text isn't in the page.`
          : `${edit.name}: its FIND text is in the page more than once.`
      );
      continue;
    }
    out = out.replace(matches[0], () => edit.replace);
  }
  return problems.length ? { html, changed: false, problems } : { html: out, changed: true, problems };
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
  console.log(result.changed ? `Applied the three Escape Pod edits to ${file}.` : `${file} already has the Escape Pod edits.`);
}
