# Flex processing

Ellivien's portal offers OpenAI's **Flex processing** when it uses
`gpt-5.6-sol`: half price, but replies can be slower, and Flex is sometimes
too busy to answer. Tick **Use Flex processing** (in Display & context),
and the Pod uses it for every OpenAI reply, All at once and As it's written,
and in the Lab. Azure, the fine-tune and the local
model aren't affected: their GPT-4o and GPT-4.1 models don't offer Flex.

**When Flex is busy,** nothing is charged, and nothing retries by itself.
Ellivien's box asks what to do: **Retry Flex** (after the wait OpenAI
suggests), **Use Standard once at full price** (for that one message; the
next one is Flex again), or **Cancel**. You're offered up to three retries.

**Worth knowing:**

- **Replies still stop at Netlify's 60-second limit,** and Flex is slower,
  so long replies are more likely to run out of time. If a Flex reply stops
  without finishing, the Pod says you may still be charged for it: check your
  usage before sending it again.
- **A Flex choice is never sent at full price instead.** If the portal's
  model can't use Flex, the message is refused with a sentence saying why,
  and nothing is charged.
- **OpenAI is winding Flex down.** Check
  [OpenAI's Flex guide](https://developers.openai.com/api/docs/guides/flex-processing/)
  before relying on it. (Checked 28 December 2026.)
