# Setting up the fine-tune's Wake / Sleep switch

The switch works with a fine-tune of GPT-4o (`gpt-4o-2024-08-06`) or
GPT-4.1 (`gpt-4.1-2025-04-14`). In both cases your fine-tuned model itself
is never touched; only its deployment, the copy Azure runs for you to chat
with, comes and goes.

- **A GPT-4o fine-tune:** Azure bills its deployment by the hour while it
  exists, even when nobody is chatting (Microsoft lists $1.70 an hour for
  Standard). So the Pod never leaves one running: **Wake** creates the
  deployment, and it's deleted again after a few quiet minutes or when the
  day's minutes run out.
- **A GPT-4.1 fine-tune:** Azure lets it use the free **Developer**
  deployment type: no hourly fee, only the per-token cost of each message.
  The catch is that Azure may remove a Developer deployment 24 hours after
  it's created, so the Pod rebuilds it for you, and there are no minutes.
  See [GPT-4.1: free hosting](#gpt-41-free-hosting) below.

Everything else in this guide is the same for both.

Either way, the Pod needs its own Azure login with permission to create and
delete deployments, on your fine-tune's Azure resource only. This guide sets
that up. It needs the **Password + KV Sync** version of the portal.

**Before you start,** train your fine-tune with Ellivien's
[How to Keep GPT-4o Until April 2028](https://ellivien.blogspot.com/2026/10/how-to-keep-gpt-4o-until-april-2028.html).
You need the finished model, and its Azure resource (the one the model was
trained in). For a GPT-4.1 fine-tune, follow the same guide but choose
`gpt-4.1-2025-04-14` as the base model.

**If creating the fine-tune gives a 404 error:** in
[ai.azure.com](https://ai.azure.com), switch off the **New Foundry** toggle
at the top to use the classic view, and create it there. That's what worked
when we tested a GPT-4.1 fine-tune in November 2026.

### Training costs

Training the fine-tune costs money, once, when Azure trains it. Azure
charges for the tokens in your examples, times how many times it goes
through them (epochs, which Azure chooses unless you set them), times your
model's price per training token. Training on the Developer tier, if Azure
offers it for your model, costs half as much as Global.

Azure needs at least 10 examples. A fine-tune that small, made just to see
its retirement date like Ellivien's guide does, costs from a few cents to
around a dollar, depending on how long the examples are and how many epochs
Azure runs. Microsoft's own tutorial, for example, billed 4,800 tokens 10
times over (48,000 tokens). A real fine-tune of your companion, with
hundreds of examples, costs more. Check the training price for your model
in Azure's pricing before you start.

Setting up the switch below is done in your web browser, and costs nothing.
After that, with GPT-4o, the next cost is when you tap **Wake**; with
GPT-4.1, it's your first message.

## 1. Make a login for the Pod (an "app registration")

1. Go to the Azure portal, [portal.azure.com](https://portal.azure.com), and
   sign in.
2. In the search box at the top, type **App registrations**, open it, and
   choose **New registration**.
3. **Name:** anything you'll recognise, for example `escape-pod-finetune`.
   **Supported account types:** the "single tenant" option (only your own
   account). Leave the rest, and choose **Register**.
4. On the page that opens (**Overview**), copy two values into a note for
   now:
   - **Application (client) ID** → this will be `FINETUNE_CLIENT_ID`
   - **Directory (tenant) ID** → this will be `FINETUNE_TENANT_ID`
5. Choose **Certificates & secrets → Client secrets → New client secret**.
   Give it a description, choose an expiry (Microsoft recommends under 12
   months; put a reminder in your calendar to make a new one before then),
   and choose **Add**.
6. Copy the secret's **Value** (not the "Secret ID") straight away: it's
   shown only once. This will be `FINETUNE_CLIENT_SECRET`. Keep it private,
   like a password.

## 2. Let it manage deployments on your fine-tune's resource only

1. Go to the Azure portal, [portal.azure.com](https://portal.azure.com), and
   search for your fine-tune's Azure resource by name. Open it.
2. On its **Overview**, copy two more values:
   - **Resource group** → `FINETUNE_RESOURCE_GROUP`
   - **Subscription ID** → `FINETUNE_SUBSCRIPTION_ID`

   Also note the resource's **name** (at the top). The Pod usually reads it
   from the endpoint in step 3, so you only need it if those differ (see
   step 5).
3. In the left menu, choose **Access control (IAM)**, then **Add → Add role
   assignment**.
4. On **Job function roles**, search for **Cognitive Services
   Contributor**, select it, and choose **Next**.
5. Next to **Members**, choose **Select members**, search for the name you
   gave the login in step 1, select it, and choose **Select**.
6. Choose **Review + assign**, then **Review + assign** again.

The login can now create and delete deployments on this one resource, and
nothing else in your Azure account.

## 3. Find the endpoint, key and model name

1. Still on the resource, open **Keys and Endpoint** (in the left menu, under
   Resource Management).
   - **Endpoint** → `AZURE_FINETUNE_ENDPOINT`. Use the address that looks
     like `https://<your-resource>.openai.azure.com`. If it shows one ending
     in `/openai/v1`, either works; the Pod removes that part.
   - **KEY 1** (choose **Show Keys**) → `AZURE_FINETUNE_API_KEY`.
2. In [ai.azure.com](https://ai.azure.com), open the project for this
   resource and find your fine-tuned model (under Fine-tuning, or Models).
   Copy its full name, which looks like
   `gpt-4o-2024-08-06.ft-…` or `gpt-4.1-2025-04-14.ft-…` →
   `FINETUNE_MODEL`.

## 4. Optional: your own content filter

If you use a custom content filter (Azure calls them guardrails) on your
other deployments, the fine-tune can use it too. Filters belong to one
resource at a time, so it needs its own copy on the fine-tune's resource:

1. In [ai.azure.com](https://ai.azure.com), open the fine-tune's project and
   find **Guardrails + controls** (it may be called Safety + security, or
   Content filters).
2. If your filter isn't listed, create it with the same settings as your
   other one, and give it a name.
3. When it asks which deployment to apply it to, skip that step. There's no
   deployment yet; the Pod attaches the filter each time it wakes the
   fine-tune.
4. Put its exact name in `FINETUNE_RAI_POLICY`.

If that setting names a filter that doesn't exist on this resource, Azure
refuses to wake the fine-tune, so it can never run with a different filter
by accident. Without the setting, Azure's default filter is used.

## 5. Add the settings in Netlify

This looks like a lot, but each value is one you copied in steps 1 to 3;
this is just where they all go. In Netlify, open your portal, go to
**Project configuration → Environment variables**, and add each one (choose
**Add a variable**):

**For both:**

```text
AZURE_FINETUNE_ENDPOINT=https://<your-resource>.openai.azure.com
AZURE_FINETUNE_API_KEY=…
FINETUNE_TENANT_ID=…
FINETUNE_CLIENT_ID=…
FINETUNE_CLIENT_SECRET=…
FINETUNE_SUBSCRIPTION_ID=…
FINETUNE_RESOURCE_GROUP=…
FINETUNE_MODEL=…
```

`FINETUNE_MODEL` is the full name you copied in step 3, starting with
`gpt-4o-2024-08-06.ft-` or `gpt-4.1-2025-04-14.ft-`. That's how the Pod
knows which kind of fine-tune it is.

**GPT-4o only, also add:**

```text
FINETUNE_TIME_ZONE=<your time zone>
```

This is your own time zone, so the day's minutes reset at your midnight. Use
its name from the
[list of time zones](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones),
for example `Europe/London`, `America/Los_Angeles` or `Asia/Tokyo`. Add the
minutes settings too if you want something other than 30 a day (see
"Choosing your fine-tune minutes" in the README).

**GPT-4.1:** nothing more. It has no minutes, so it doesn't need a time
zone.

**Also, for both:**

- Add `FINETUNE_RAI_POLICY` if you did step 4.
- **The resource's name:** the Pod reads it from the endpoint (the
  `<your-resource>` part of `https://<your-resource>.openai.azure.com`). If
  your resource's name (from step 2) is different, also add
  `FINETUNE_ACCOUNT` with its name. If you're not sure, try Wake: if the
  name is wrong, the message says so.
- **The deployment's name:** each time it wakes the fine-tune, the Pod
  creates a deployment called `escape-pod-finetune`. To use another name,
  add `AZURE_FINETUNE_DEPLOYMENT`.
- If you test on Netlify preview deploys, make sure the settings apply to
  all deploy contexts, not only Production.

Then redeploy your portal so it picks them up.

## 6. Try it

1. In the portal's Settings, choose **Fine-tune** as the engine. A pill
   appears above the message box saying the fine-tune is asleep.
2. Tap **Wake**. Waking takes a few minutes (3 to 6 is usual). The pill
   checks every 15 seconds and changes to awake as soon as Azure reports it's
   ready, or it answers a message. With GPT-4o, the minutes count from the
   moment you tap Wake; with GPT-4.1, the pill says "free hosting" instead.
3. Send a message. With GPT-4o, if you send one while it's asleep, the Pod
   says so instead of sending it anywhere else; with GPT-4.1, it wakes it.
   While it's still waking, Azure may not be ready to answer yet, and the
   Pod says that too.
4. To be sure it's really your fine-tune answering, send a message in the
   Lab with the Lab's engine on Fine-tune: each reply's setup, in the
   speed-test export, records the model name Azure itself reported, which
   starts with your fine-tune's name.
5. **GPT-4o:** tap **Sleep** when you're done, or let it sleep by itself
   after the quiet minutes (10 by default, counted from when it's awake, so
   a slow wake isn't cut short). The automatic sleep runs only on
   your published site, so on a preview deploy, tap Sleep yourself.
   Afterwards, check in [ai.azure.com](https://ai.azure.com) that the
   fine-tune's project lists no deployments. That confirms it's asleep and
   not billing.
6. **GPT-4.1:** leave it awake; it doesn't sleep by itself. To check the
   rebuild, delete its deployment in [ai.azure.com](https://ai.azure.com):
   within about 5 minutes the Pod makes it again. Its rebuilds and refreshes
   run only on your published site.

As a safety net, the Pod checks every minute and, every 15 minutes while the
fine-tune should be asleep (GPT-4.1 on Developer included), deletes its
deployment if it finds one still there, so a forgotten one can't keep
billing.

## GPT-4.1: free hosting

When `FINETUNE_MODEL` starts with `gpt-4.1`, the Pod recognizes a GPT-4.1
fine-tune and uses Azure's free **Developer** deployment type, at 50K tokens
a minute: no hourly fee, only the per-token cost of each message. Microsoft
offers it for GPT-4.1 fine-tunes (including `gpt-4.1-mini` and
`gpt-4.1-nano`), not for GPT-4o ones.

Like GPT-4o fine-tunes, GPT-4.1 ones have shown a retirement date of April
2028 once deployed, later than Microsoft's public table (14 October 2027).
Check the date your own deployment shows before relying on it.

Developer has two catches:

- **Azure may remove the deployment 24 hours after it's created.** Your
  fine-tuned model isn't affected; only the deployment goes, and it can be
  made again.
- **No uptime guarantee, and no promise about which region your data stays
  in.** If you need either, set `FINETUNE_SKU` to `Standard` (see below), and
  the minutes and sleep work as for GPT-4o.

So with Developer, the Pod works differently:

- **No minutes, and no sleeping.** Tap **Wake** once, and it stays awake.
  The pill says "The fine-tune is awake · free hosting", with no Sleep
  button, because keeping it awake costs nothing. To switch it off for good,
  remove the `FINETUNE_…` settings in Netlify: the Pod stops looking after
  it, and Azure removes the deployment by itself within a day (or delete it
  in [ai.azure.com](https://ai.azure.com) once the settings are gone).
  Deleting it while the settings are still there doesn't work, because the
  Pod rebuilds it.
- **It refreshes during a quiet spell.** Once the deployment is 20 hours old
  and nobody has chatted for 30 minutes, the Pod rebuilds it, so the 24 hours
  start again while you're not using it. The pill says it's refreshing.
- **If Azure removes it anyway, it rebuilds it.** Every 5 minutes the Pod
  checks the deployment is still there, and if not, makes it again. If a
  message finds it missing, the Pod rebuilds it within a minute. A rebuild
  takes a few minutes (5 to 6 in our test).
- **A message sent while it's asleep wakes it,** and tells you it's on its
  way.

It needs only the "for both" settings in step 5. To change the speed, add
`FINETUNE_CAPACITY` (in thousands of tokens a minute; 50 unless set).

**Make one deployment yourself to see its date?** You can, like Ellivien's
guide does, but delete it before you set up the Pod, or give it a different
name from the Pod's. While the Pod's fine-tune is asleep, its safety check
deletes any deployment with the Pod's name, so a forgotten one can't keep
running.

**Choosing the type yourself:** `FINETUNE_SKU` overrides all of this. Set it
to `Developer` for free hosting, or to `Standard` or `GlobalStandard` for the
hourly kind with minutes and sleep. Only the type decides, so the Pod never
rebuilds anything on its own that bills by the hour.

## A note on the client secret

Microsoft recommends certificates rather than client secrets for apps in
production. A Netlify function can't easily use a certificate, so the Pod
uses a client secret, kept to as little risk as possible: it's stored only in
Netlify's settings, it can only manage deployments on this one resource, and
it expires. If it ever leaks, delete it in **Certificates & secrets** and
make a new one.
