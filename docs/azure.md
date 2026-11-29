# Setting up Azure with the Escape Pod

Azure offers the unchanged `gpt-4o-2024-11-20`, which Microsoft lists as
retiring on 14 April 2027. This guide connects it to your portal through the
Pod.

**For GPT-4.1,** the steps are the same: deploy `gpt-4.1` version
`2025-04-14` instead (also listed as retiring on 14 April 2027), and use its
deployment name below. The speed-test export then shows
`gpt-4.1-2025-04-14`.

## 1. Create the Azure deployment with Ellivien's guide

Follow Ellivien's
[How to Keep GPT-4o Until April 2027](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2027.html),
**steps 1 to 6**: the Azure account and resource, checking that the exact
model version exists and that you have quota, deploying it (version
`2024-11-20`), and collecting the endpoint and key.

Her guide's own notes are worth following, especially on capacity: she
started at 10K tokens a minute and hit rate limits, and settled on 50K for a
single companion. Capacity is how much the deployment can handle at once,
not a prepaid amount.

**Skip her Part Two** ("choose how you will actually talk to it"),
including its Ellivien Portal route. The Pod is that connection, so don't
merge an Azure provider into your portal's `openai-proxy`, and don't add a
separate provider selector: the Pod adds its own Engine choice to Settings.
Her **Part Three** (proving the live route) is replaced by step 5 below.

## 2. Find the three values

In the Azure portal, [portal.azure.com](https://portal.azure.com):

1. Search for your Azure OpenAI resource by name and open it.
2. Open **Keys and Endpoint** (in the left menu, under Resource
   Management).
   - **Endpoint** → `AZURE_OPENAI_ENDPOINT`. Use the address that looks like
     `https://<your-resource>.openai.azure.com`. If it shows one ending in
     `/openai/v1`, either works; the Pod removes that part.
   - **KEY 1** (choose **Show Keys**) → `AZURE_OPENAI_API_KEY`. Keep it
     private, like a password.
3. The name you gave the deployment in her step 5 (her example is
   `companion-gpt-4o-2024-11-20`) → `AZURE_OPENAI_DEPLOYMENT`.

Her guide also names `AZURE_OPENAI_API_VERSION`. With the Pod you can leave
it out; it uses `2024-10-21` unless you set it.

## 3. Add them in Netlify

In Netlify, open your portal, go to **Project configuration → Environment
variables**, and add each one (choose **Add a variable**):

```text
AZURE_OPENAI_ENDPOINT=https://<your-resource>.openai.azure.com
AZURE_OPENAI_API_KEY=…
AZURE_OPENAI_DEPLOYMENT=companion-gpt-4o-2024-11-20
```

If you test on Netlify preview deploys, make sure they apply to all deploy
contexts, not only Production. Then redeploy your portal (Deploys → Trigger
deploy) so it picks them up.

## 4. Choose Azure

- **Password + KV Sync version:** open the portal's Settings and choose
  **Azure** under **Engine**. The choice is saved for all your devices.
- **Basic version:** add `ESCAPE_POD_ENGINE=azure` in Netlify and redeploy.

Azure is no longer greyed out once its three settings are in. If it still
is, it names the setting that's missing.

## 5. Check it's really Azure answering

1. In the portal, choose **Go to the Lab**, and in its settings choose
   **Azure** as the Lab's engine (Password + KV Sync version).
2. Make sure **Speed test mode** is on, and send a message.
3. Choose **Export this chat's speed tests**. Its setup lines show the model
   Azure itself reported: `gpt-4o-2024-11-20`.

Then go back to your main chats and talk as usual. Both reply styles work
with Azure: **All at once**, or **As it's written** to see the words as they
arrive.

## Costs

Azure bills each message by the tokens sent and received; there's no charge
while you're not chatting. Ellivien's guide links to Microsoft's current
prices, and suggests a small budget and billing alerts in Azure before you
start.
