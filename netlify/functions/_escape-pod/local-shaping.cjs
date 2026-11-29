'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — shaping a request for a local model.
 *
 * Used for the local engine only. Azure and the fine-tune get the messages
 * exactly as the portal sent them.
 *
 * 1. Taking turns. Some local models only accept one system message at the
 *    start, then user and assistant turns that strictly alternate, starting
 *    with the user. Back-to-back turns from the same side are joined, and a
 *    chat that starts with the companion gets a short user turn first.
 *
 * 2. Reuse. A local model can skip re-reading the start of a request that
 *    matches the previous one, but only up to the first thing that changed.
 *    The Ellivien portal ends the companion prompt with the current time, to
 *    the minute, so the whole chat after it was re-read on every message.
 *    Here the time sentence, and any extra system notes from other add-ons
 *    (a memory fragment, a recall summary), move into the newest user turn,
 *    just before its words. The prompt and the history then match the
 *    previous request and can be reused. Nothing is dropped or shortened.
 *    Notes that stay the same message after message (STABLE_NOTES, such as
 *    the MemFrags connector's one-line explanation) stay at the top with the
 *    prompt instead, so they're read once.
 *
 * 3. Warm-ups (warmup-handler.cjs). A warm-up is the chat so far, sent ahead
 *    of the next message so the model has already read it. It must end
 *    exactly where the next real message will begin, so the notes that
 *    change every message (the time, other add-ons' notes) are left out
 *    instead of moved: in the real message they go in front of its words.
 *
 * 4. Half an emoji (a "lone surrogate", left when text is cut between an
 *    emoji's two halves) makes llama.cpp reject the whole request as invalid
 *    JSON. Each half is sent as the replacement character instead.
 */

const CONTINUES = '(The conversation continues.)';
const NOTES_OPEN = '[Notes for this reply, from the portal (not part of the message):';
const NOTES_CLOSE = ']';

// Extra system notes that don't change from message to message, recognised
// by how they start. They stay at the top with the companion prompt.
const STABLE_NOTES = [/^Memory fragment notes:/];

function isStableNote(text) {
  return STABLE_NOTES.some((pattern) => pattern.test(text));
}

// The sentence the Ellivien portal adds to the end of the companion prompt
// (getLocalTimeContext in its index.html). Both apostrophe styles accepted.
const TIME_SENTENCE = /\n\nThe user[’']s device currently reports [^\n]*$/;

function isSystem(message) {
  return message?.role === 'system' || message?.role === 'developer';
}

function isPlainTurn(message) {
  return (
    (message?.role === 'user' || message?.role === 'assistant') &&
    !message.tool_calls &&
    !message.tool_call_id
  );
}

function asParts(content) {
  if (Array.isArray(content)) return content;
  const text = typeof content === 'string' ? content : '';
  return text ? [{ type: 'text', text }] : [];
}

function joinContent(first, second) {
  if (Array.isArray(first) || Array.isArray(second)) {
    return [...asParts(first), ...asParts(second)];
  }
  return [first, second].filter((text) => typeof text === 'string' && text.trim()).join('\n\n');
}

function systemText(content) {
  if (typeof content === 'string') return content;
  return asParts(content)
    .filter((part) => part?.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

// Splits the time sentence off the end of the companion prompt.
function splitTimeSentence(text) {
  const match = TIME_SENTENCE.exec(text);
  if (!match) return { prompt: text, time: '' };
  return { prompt: text.slice(0, match.index), time: match[0].trim() };
}

function notesBlock(notes) {
  return `${NOTES_OPEN}\n\n${notes.join('\n\n')}\n${NOTES_CLOSE}`;
}

function shapeForLocal(messages, { warmup = false } = {}) {
  if (!Array.isArray(messages)) return messages;
  let basePrompt = '';
  const stable = [];
  const notes = [];
  const turns = [];

  messages.forEach((message, index) => {
    if (isSystem(message)) {
      const text = systemText(message.content).trim();
      if (!text) return;
      if (index === 0) {
        const { prompt, time } = splitTimeSentence(text);
        basePrompt = prompt.trim();
        if (time) notes.unshift(time);
      } else if (isStableNote(text)) {
        stable.push(text);
      } else {
        notes.push(text);
      }
      return;
    }
    const previous = turns[turns.length - 1];
    if (isPlainTurn(message) && isPlainTurn(previous) && previous.role === message.role) {
      turns[turns.length - 1] = { ...previous, content: joinContent(previous.content, message.content) };
      return;
    }
    turns.push({ ...message });
  });

  if (turns[0]?.role === 'assistant') turns.unshift({ role: 'user', content: CONTINUES });

  const systemParts = [...(basePrompt ? [basePrompt] : []), ...stable];
  if (notes.length && !warmup) {
    let newestUser = -1;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].role === 'user' && isPlainTurn(turns[i])) {
        newestUser = i;
        break;
      }
    }
    if (newestUser >= 0) {
      turns[newestUser] = {
        ...turns[newestUser],
        content: joinContent(notesBlock(notes), turns[newestUser].content)
      };
    } else {
      // No user turn to carry them: they stay with the prompt.
      systemParts.push(...notes);
    }
  }

  return [
    ...(systemParts.length ? [{ role: 'system', content: systemParts.join('\n\n') }] : []),
    ...turns
  ];
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// JSON.stringify replacer: every text value is made well-formed.
function wellFormedText(_key, value) {
  return typeof value === 'string' ? value.replace(LONE_SURROGATE, '\uFFFD') : value;
}

module.exports = {
  CONTINUES,
  NOTES_OPEN,
  STABLE_NOTES,
  shapeForLocal,
  splitTimeSentence,
  wellFormedText
};
