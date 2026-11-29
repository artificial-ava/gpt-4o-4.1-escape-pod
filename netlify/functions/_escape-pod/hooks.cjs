'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — the place for other add-ons.
 *
 * Add-ons such as Ellivien MemFrags and Ellivien Three-Tier Context add
 * their context inside the portal's own openai-proxy. Messages sent through
 * the Escape Pod (Azure, the fine-tune, the local model) don't pass through
 * that proxy, so they would quietly go without it.
 *
 * If your openai-proxy adds anything to the messages before sending them,
 * make the same calls here, with the same settings, so every engine gets the
 * same context. With nothing installed, leave this as it is.
 *
 * Have Ellivien MemFrags? See integrations/memfrags/README.md: the Pod has an
 * optional connector for it (memfrags.cjs) that also lays fragments out the
 * fast way for a local model. Without MemFrags, ignore it.
 *
 * `memfragsOff` is true when the Lab's MemFrags switch is off for this reply
 * (only shown when this file exports `memfrags: true`, as the MemFrags guide
 * does).
 *
 * `messages` is what the portal sent: [{ role, content }, …], with the
 * companion prompt first. Return the messages to send. Insert extra context
 * as { role: 'system', content } right after the first message, as MemFrags
 * asks. For the local engine the Pod later moves such notes next to the
 * newest message, so the model can reuse what it already read.
 *
 * If this throws, the message is still sent, without the extra context, and
 * the error is logged. A memory store being briefly unreachable should never
 * stop a conversation.
 */

async function prepareMessages(messages, { engine, memfragsOff } = {}) {
  void engine;
  void memfragsOff;
  return messages;
}

module.exports = { prepareMessages };
