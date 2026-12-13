---
title: Send webhooks
description: Publish a signed event to a customer's endpoints, confirm delivery and retry a failure.
---

Send a signed event to a customer’s URL. [Use a coding agent](#with-a-coding-agent) or follow the steps below.

## From the dashboard

Open **Send → Outgoing events** in [the dashboard](/app). Choose
**Copy setup for agent** to take a local-first brief to your coding agent.
The brief includes your environment ID. It leaves out secrets, endpoint
URLs and event data.

1. Choose **Set up manually**. Enter a customer name, HTTPS endpoint and
   event types separated by commas. **Advanced** lets you use your app’s
   customer ID and name additional endpoints. Otherwise, Acme Ltd becomes
   `acme-ltd.main`. Confirm **Add subscriber**.
2. Choose **Send event**, select a customer and event, and edit the sample
   JSON. Check the list of matching endpoints before confirming. This is
   a real delivery. Use **To → Add subscriber** for another customer.
3. Choose **View event** to inspect delivery attempts. A new send gets a
   new ID. After an uncertain result retry in the same form with unchanged
   data. For your application, always reuse the original business event ID.

Manage endpoints and their signing keys in **Send → Subscribers**.

## Route GitHub events

Choose **Create route** on an incoming GitHub event or open **Automate → Routes**.
Select a GitHub source with enforced verification, the activity you care about
and a customer subscribed to `github.notice`. Where a dedicated Slack action
is configured, you can select its channel instead. **Preview route** shows
a sample message without contacting subscribers. **Create route** adds to
existing routing. Check for another sender first.

The route publishes short messages about pull requests, reviews, issues,
releases, stars and forks. Workflow notifications cover `ci.yml` and
`deploy.yml` under `.github/workflows`. Messages use fixed wording and links
built from repository and object identifiers. Test events and unsupported
activity do not publish. A matching request and its outgoing event each
count towards usage. Follow **View outgoing event** from the route attempt.
If a subscriber fails, replay that outgoing delivery.

## Add a subscriber

Choose who should receive the webhook, where to send it and which event
they want. You can set this up in your project without an account.

```bash
npx durablehooks init send
```

Enter a customer ID, an HTTPS URL you control for testing and an event
like `invoice.paid`. This creates `durablehooks.config.ts` in your project.
It won’t overwrite an existing file or send anything.

### Connect your customer’s URL

When you’re ready to deliver, [install the CLI](/docs/cli#install-the-cli),
[sign in](/docs/cli#signing-in) and [choose your environment](/docs/cli#choosing-where-commands-go).
In an empty environment you can [apply your config](#use-a-config-file).

For an existing environment, use `dh subscribe` to add a URL without changing
other routes. Replace the example customer ID, URL and events with yours.
For a local stack, pass `--local` on every command and use its local HTTP URL.

```bash
dh subscribe acme https://customer.example.com/events --name billing --event invoice.paid --event invoice.refunded
```

Omit `--name` to use `main`. Repeating the same command is safe. A different
URL or event list under that name is refused. From your app, POST
`{"recipient":"acme","endpoint":"billing","url":"https://customer.example.com/events","events":["invoice.paid","invoice.refunded"]}`
to `/v1/environments/:environmentId/subscriptions` with the same authorization
as publishing. Check the result with `dh routing --json`.

### Use a config file

If you used `init send`, open the file it created. Otherwise you can add a
subscription to your existing config. The name before the dot is your
customer ID. The name after it distinguishes their endpoints. Each part
takes up to 63 lowercase letters, digits, hyphens or underscores and starts
with a letter or digit. Choose stable IDs. Never reuse one for a new customer.

```ts [durablehooks.config.ts]
export default {
  destinations: {
    "acme.billing": {
      url: "https://customer.example.com/events",
      events: ["invoice.paid", "invoice.refunded"],
    },
  },
  connections: [],
};
```

Replace the URL with your customer's public HTTPS endpoint. Routing and
attempt history show URLs. Keep credentials, including Slack webhook URLs,
out of them. [Preview the change](/docs/cli#review-a-change-before-applying-it) before replacing routing. Use
`dh routing` to check it. Keep existing sources and connections in the file.
For a local stack running with `bun run dev`, use a localhost URL and pass
`--local` to every command. Publishing requires the API. The standalone
`dh dev` simulator only handles test traffic.

### Share the signing secret

Share the key from **Subscribers** through a secure channel. For your own
receiver, load it directly into its environment. Use the destination name
from your config, such as `acme.main` for a customer created with `init send`.

```bash
export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination acme.billing)"
```

[Verify the raw body](/docs/signed-deliveries) before processing it. Deduplicate
on `webhook-id`, which stays the same across retries and manual replay.

## Publish

### TypeScript

Install `durablehooks` in your server project. Use a version that exports
`durablehooks/sdk`. Keep the API key in server configuration.

```ts
import { createClient } from "durablehooks/sdk";

const hooks = createClient<{ "invoice.paid": { amount: number } }>({
  apiKey: process.env.DURABLEHOOKS_API_KEY!,
  environmentId: process.env.DURABLEHOOKS_ENVIRONMENT!,
});

// Once, when onboarding this customer
await hooks.subscribe({
  recipient: "acme",
  url: "https://customer.example.com/events",
  events: ["invoice.paid"],
});

// Later, when the invoice is paid
const receipt = await hooks.publish({
  recipient: "acme",
  type: "invoice.paid",
  id: "inv_42",
  data: { amount: 4200 },
});
```

Check `receipt.deliveries` for matches. On a lost response, retry the same
event with identical data. Catch `DurablehooksError` and check its `code`
and `status`. An `EventConflict` means this ID already identifies different
content. A `DestinationExists` means you should inspect existing routing.

On the receiving server, use the destination secret to verify the original
bytes before parsing JSON. A bad signature or a timestamp more than five
minutes from your clock throws. Reject the request if verification fails.

```ts
import { verifyWebhook } from "durablehooks/sdk";

const body = new Uint8Array(await request.arrayBuffer());
const deliveryId = await verifyWebhook({
  headers: request.headers,
  body,
  secret,
});
```

[Try the Next.js, Hono, Express and Workers examples](https://github.com/durablehooks/durablehooks/tree/main/examples/sdk).

### CLI and HTTP

```bash
dh publish invoice.paid --to acme --id inv_42 -d '{"amount":4200}' --json
```

Use `-d @event.json` or `-d -` for private data. From your app, send the
same event with an [environment API key](/docs/api-keys).

```js
const response = await fetch(`${api}/v1/environments/${environmentId}/events`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    recipient: "acme",
    id: "inv_42",
    type: "invoice.paid",
    data: { amount: 4200 },
  }),
});
if (!response.ok) throw new Error(`Publish failed (${response.status})`);
const { id, duplicate, deliveries } = await response.json();
if (!deliveries.length) throw new Error("No subscribers");
```

Only Acme's endpoints subscribed to exactly `invoice.paid` get a POST
with `{"id":"inv_42","type":"invoice.paid","data":{"amount":4200}}`.
The receipt's `id` is the Activity request ID. Acceptance means the event
is stored. An empty delivery list means no subscribers matched. The CLI
exits with 1 in this case. Fix the subscription and publish with a new ID.

Retry an uncertain publish with the same recipient, ID, type and data,
including object key order. During [retention](/docs/plans-and-usage),
a repeat returns the original IDs with `duplicate: true`. Different content
returns HTTP 409. Once the event expires its ID can be accepted again.

## Confirm and recover

Open **Send → Outgoing events** and select **Outcome → Failed**. Open an event to inspect each endpoint's response and next retry. Or run

```bash
dh requests deliveries <request-id> --json
dh deliveries replay <failed-delivery-id>
dh deliveries get <failed-delivery-id> --json
```

After fixing the receiver, choose **Replay delivery** on the failed attempt. Confirm the environment and destination. A replay may repeat side effects. Check the new attempt before retrying again. Use the **Deliveries** tab to see attempts across outgoing events.

Correcting an active subscriber’s URL keeps its signing key and redirects retries to the corrected URL. Removing and adding the same name creates a new subscriber with a new key. Earlier deliveries still use the old key and their last recorded URL, including on replay.
Earlier deliveries keep the retry limit recorded when they were created or
last sent. If no limit was recorded, the default retry schedule applies.
A successful replay to a retired URL cannot resolve an issue at the new one.

Unsubscribing stops new events. Cancel pending deliveries separately
before retiring a URL. Each new delivery counts towards usage.

## With a coding agent

In the selected environment, start `dh mcp` and ask for `list_subscriptions`
and `list_outgoing_events`. The first omits URLs. The second returns event
types, request IDs, recipients and outcome counts without bodies. Use
`{"deliveries":"none"}` for events without matches, or
`{"recipient":"acme","deliveries":"failed"}` for failures. Pass a request ID
to `get_timeline`, then the affected delivery ID to `get_delivery`.

For changes, enable only the flag you need on the server. Confirm the
environment and inputs with the user before passing `confirmed: true`.

- `--allow-subscribe` enables `subscribe_endpoint` with `recipient`, `endpoint`,
  a public `url` and an `events` array.
- `--allow-publish` enables `publish_event` with `recipient`, `id`, `type` and
  `data`. Check the returned `id` with `get_timeline`.
- `--allow-replay` enables `replay_delivery` with a single `deliveryId`.
  Check `get_delivery` for a new attempt. Acceptance alone doesn't mean delivery.

Copy this prompt into an agent working in your project. You can build and
test the publisher locally without signing in.

```text [Agent prompt]
Help me publish webhooks from this app using Durablehooks. Find the code
that records a customer-facing event. Ask which event to use if unclear.
In TypeScript use durablehooks/sdk if available. Otherwise add a server-side publisher for
POST /v1/environments/{environmentId}/events with bearer authentication.
Keep the API key in server configuration. Never log or commit it.

Use the stable customer ID as recipient, a stable event ID as id, the
event name as type and only customer-visible fields as data. Retry an
uncertain response with the same ID and identical body. Report an empty
deliveries list separately from an accepted delivery.

Use a local stub and synthetic data. Test a successful publish, a lost
response followed by a duplicate receipt and no matching subscribers.
Show me the tests and the subscription my customer would need. Do not
create subscriptions, use real credentials or contact external services.
```

When you're ready for a real delivery, [add a subscriber](#add-a-subscriber)
and [check the result in Outgoing events](#confirm-and-recover).
