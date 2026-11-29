'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — optional connector for Ellivien MemFrags
 * (github.com/ellivien/ellivien-memfrags).
 *
 * Only for portals that already have MemFrags. Nothing calls this unless
 * hooks.cjs is set up as integrations/memfrags/README.md shows; a portal
 * without MemFrags never loads it.
 *
 * Without it, replies that go through the Pod (Azure, the fine-tune, the
 * local model, and OpenAI shown as it's written) would get no fragments,
 * because MemFrags adds them inside the portal's own openai-proxy.
 *
 * It uses MemFrags' own code (its memory-fragment-utils.cjs, passed in as
 * `memfrags`) and the fragment library the portal already loads with
 * MemFrags' own store. It doesn't change MemFrags or its library.
 *
 *   OpenAI, Azure, the fine-tune: exactly what MemFrags does in the proxy.
 *     The fragments matched by the newest message go in one note right
 *     after the companion prompt.
 *
 *   The local model: the layout from the portal the Pod came from. A local
 *     model can skip re-reading the start of a chat it has already read, so
 *     each fragment rides with the message that triggered it, as a labelled
 *     note before that message's words. It's then part of the chat history:
 *     read once, and reused after that. It stays while that message is in
 *     the chat window (with chunked trimming, until its chunk drops), and a
 *     fragment already noted earlier isn't repeated. One fixed line at the
 *     top explains these notes (it stays at the top; see local-shaping.cjs),
 *     there from the first message so it never changes the top later.
 */

const FRAGMENT_NOTE_OPEN = '[Memory fragment, from the portal (not part of the message)';
const FRAGMENT_RULES_NOTE =
  'Memory fragment notes: a note starting "[Memory fragment, from the portal" inside a user message was added by the portal because that message mentioned it; the user did not write it. Treat it as stable profile/context memory while that message is in the conversation.';

function isSystem(message) {
  return message?.role === 'system' || message?.role === 'developer';
}

// After the companion prompt (and any other leading system notes), before
// the conversation: where MemFrags' own example puts its note.
function insertAfterSystem(messages, note) {
  const output = [...messages];
  const first = output.findIndex((message) => !isSystem(message));
  output.splice(first === -1 ? output.length : first, 0, { role: 'system', content: note });
  return output;
}

function textOf(memfrags, content) {
  // MemFrags reads the newest user message this way; the same for every message.
  return memfrags.extractLatestUserText([{ role: 'user', content }]);
}

function uniqueByDefinition(matches, seen) {
  const fresh = [];
  for (const match of matches) {
    const definition = String(match.fragment || '').trim();
    if (!definition || seen.has(definition)) continue;
    seen.add(definition);
    fresh.push(match);
  }
  return fresh;
}

function fragmentNote(matches) {
  const keywords = matches.map((match) => `"${match.keyword}"`).join(', ');
  return `${FRAGMENT_NOTE_OPEN}, triggered by ${keywords}:\n${matches.map((match) => match.fragment).join('\n\n')}\n]`;
}

function withNoteFirst(content, note) {
  if (Array.isArray(content)) return [{ type: 'text', text: note }, ...content];
  const text = typeof content === 'string' ? content : '';
  return text ? `${note}\n\n${text}` : note;
}

// The local model's layout: fragments ride with the messages that triggered
// them. The line explaining those notes is always there while MemFrags has a
// library, even before any fragment is triggered: it sits at the top, and
// adding it later would make the model re-read the whole chat.
function attachToMessages(messages, fragments, memfrags) {
  const withRules = insertAfterSystem(messages, FRAGMENT_RULES_NOTE);
  if (!memfrags.extractLatestUserText(messages)) return withRules;
  const seen = new Set();
  const output = messages.map((message) => {
    if (message?.role !== 'user') return message;
    const text = textOf(memfrags, message.content);
    if (!text) return message;
    const fresh = uniqueByDefinition(memfrags.detectKeywords(text, fragments), seen);
    if (!fresh.length) return message;
    return { ...message, content: withNoteFirst(message.content, fragmentNote(fresh)) };
  });
  return insertAfterSystem(output, FRAGMENT_RULES_NOTE);
}

/**
 * messages:  what the portal sent ([{ role, content }], prompt first)
 * engine:    'openai' | 'azure' | 'finetune' | 'local'
 * fragments: the library, from MemFrags' own store (store.load())
 * memfrags:  MemFrags' memory-fragment-utils.cjs
 */
function withMemFrags(messages, { engine, fragments, memfrags } = {}) {
  if (!Array.isArray(messages) || !memfrags) return messages;
  const library = memfrags.normaliseFragments(fragments || []);
  if (!library.length) return messages;
  if (engine === 'local') return attachToMessages(messages, library, memfrags);
  const result = memfrags.buildMemoryFragmentContext(messages, library);
  return result.used ? insertAfterSystem(messages, result.systemBlock) : messages;
}

module.exports = { FRAGMENT_NOTE_OPEN, FRAGMENT_RULES_NOTE, withMemFrags };
