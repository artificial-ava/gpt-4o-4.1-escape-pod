#!/usr/bin/env node
// Applies the index.html edits from
// integrations/ellivien-portal/index-html-edits.txt to a portal's page.
//
//   node scripts/apply-index-edits.mjs path/to/index.html
//   node scripts/apply-index-edits.mjs --skip=1,2 path/to/index.html
//
// --skip leaves the named edits out, for a page where they're made by hand
// (Voice Mode wired in a way the edits don't know: integrations/voice-mode/).
//
// It changes the file only if every edit matches exactly once, so a page that
// has changed since the Pod was written is left alone, with a message saying
// which edit didn't match. Running it twice does nothing the second time.
// When two versions of an edit match and one contains the other (a page with
// Voice Mode still has the plain reply code inside its own), the longer, more
// specific one is used; two different versions matching is still refused.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
    return { number: Number(head[1]), name: `Edit ${head[1]} (${head[3].trim()})`, finds: finds.map((find) => find.text), replaces: pairUp(head[1], finds, replaces) };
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
export function applyEdits(html, edits = readEdits(), { skip = [] } = {}) {
  const problems = [];
  const applied = [];
  const already = [];
  let out = html;
  for (const edit of edits) {
    if (skip.includes(edit.number)) continue;
    if (edit.replaces.some((replace) => html.includes(replace))) {
      already.push(edit.name);
      continue;
    }
    // Made by an earlier edit in this run (Edit 1's Voice Mode version writes
    // Edit 6's line in its final form).
    if (edit.replaces.some((replace) => out.includes(replace))) {
      applied.push(edit.name);
      continue;
    }
    let matches = edit.finds.map((find, index) => index).filter((index) => count(out, edit.finds[index]) > 0);
    if (matches.length > 1) {
      // The one version that contains every other matching version.
      const specific = matches.filter((index) => matches.every((other) => other === index || edit.finds[index].includes(edit.finds[other])));
      if (specific.length === 1) matches = specific;
    }
    if (matches.length !== 1 || count(out, edit.finds[matches[0]]) !== 1) {
      problems.push(
        matches.length === 0
          ? `${edit.name}: its FIND text isn't in the page.`
          : matches.length > 1
            ? `${edit.name}: more than one version of its FIND text is in the page.`
            : `${edit.name}: its FIND text is in the page more than once.`
      );
      continue;
    }
    out = out.replace(edit.finds[matches[0]], () => edit.replaces[matches[0]]);
    applied.push(edit.name);
  }
  if (problems.length) return { html, changed: false, problems, applied: [], already };
  return { html: out, changed: applied.length > 0, problems, applied, already };
}

// Voice Mode keeps a backup of each recording until a reply comes back, and a
// cancelled turn should keep it. With the Pod, closing voice mode stops the
// reply, and a cancelled spoken turn returns an empty reply. Voice Mode glue
// that deletes the backup whenever voice mode closed after a turn would then
// delete the recording of a turn that got no answer.
// `glue` is the page's voice-mode/portal-voice.js (null if it wasn't found).
// Returns what to tell the person, or '' when there's nothing to say.
export function voiceBackupNote(html, glue) {
  if (!/EllivienPortalVoiceHost|portal-voice\.js/.test(html)) return '';
  if (glue === null) {
    return (
      'This page has Voice Mode. Check that a cancelled spoken turn keeps its recording backup:\n' +
      'see "Keep the recording of a cancelled turn" in integrations/voice-mode/README.md.'
    );
  }
  const line = glue.split('\n').find((text) => /completeRecovery\(/.test(text) && /signal\.aborted/.test(text));
  if (!line || /\breply\b/.test(line)) return '';
  return (
    'voice-mode/portal-voice.js deletes a turn\'s recording backup when voice mode closes, even if no reply\n' +
    'came back. With the Pod, closing voice mode stops the reply, so that would delete the recording of an\n' +
    'unanswered turn. Change this line so it checks the reply too (add "reply &&"):\n' +
    `  ${line.trim()}\n` +
    'Any note in the Voice Mode files saying a reply is still saved when voice mode closes needs updating too.\n' +
    'See "Keep the recording of a cancelled turn" in integrations/voice-mode/README.md.'
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const skipArg = args.find((arg) => arg.startsWith('--skip='));
  const skip = skipArg ? skipArg.slice('--skip='.length).split(',').map(Number).filter(Boolean) : [];
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file) {
    console.error('Usage: node scripts/apply-index-edits.mjs [--skip=1,2] path/to/index.html');
    process.exit(1);
  }
  const page = readFileSync(file, 'utf8');
  const result = applyEdits(page, readEdits(), { skip });
  if (result.problems.length) {
    console.error(`Nothing was changed in ${file}:\n- ${result.problems.join('\n- ')}`);
    // Voice Mode can be wired in many ways; one the edits don't know stops
    // them at Edit 1 or 2.
    if (/EllivienPortalVoiceHost|portal-voice\.js/.test(page) && result.problems.some((problem) => /^Edit [12] /.test(problem))) {
      console.error(
        'This page has Voice Mode, wired in a way Edits 1 and 2 don\'t know. Make those two by hand, as\n' +
          'integrations/voice-mode/README.md describes, and run this again with --skip=1,2 for the other seven.'
      );
    }
    process.exit(1);
  }
  const left = skip.length ? ` Left for you: Edit${skip.length > 1 ? 's' : ''} ${skip.join(' and ')}.` : '';
  // The Voice Mode glue sits in voice-mode/ next to the page, or one folder up
  // (the Password + KV page shares the basic page's copy in some portals).
  const gluePath = [join(dirname(file), 'voice-mode/portal-voice.js'), join(dirname(file), '../voice-mode/portal-voice.js')].find((path) => existsSync(path));
  const voiceNote = voiceBackupNote(page, gluePath ? readFileSync(gluePath, 'utf8') : null);
  if (result.changed) writeFileSync(file, result.html);
  console.log(
    result.changed
      ? `Applied ${result.applied.length} Escape Pod edit${result.applied.length === 1 ? '' : 's'} to ${file}${result.already.length ? ` (${result.already.length} were already there)` : ''}.${left}`
      : `${file} already has all the Escape Pod edits.${left}`
  );
  if (voiceNote) console.log(`\n${voiceNote}`);
}
