---
title: Send webhooks
description: Publish a signed event to a customer's endpoints, confirm delivery and retry a failure.
---

When an invoice is paid, give your customer a signed event. Each subscribed
endpoint gets its own delivery, signing secret and attempt history.

## Add a subscriber

Add one endpoint without replacing any existing routes. Replace the example
URL with your own receiver. For the local stack, pass `--local` on **every**
command and use its local HTTP receiver URL.

```bash
dh subscribe acme https://customer.example.com/events --name billing --event invoice.paid --event invoice.refunded
```

Omit `--name` to use `main`. Repeating the same command is safe. A different
URL or event list under that name is refused. From your app, POST
`{"recipient":"acme","endpoint":"billing","url":"https://customer.example.com/events","events":["invoice.paid","invoice.refunded"]}`
to `/v1/environments/:environmentId/subscriptions` with the same authorization
as publishing. Check the result with `dh routing --json`.

To manage the subscription in version control, add it to your config. The name before the dot is your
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
out of them. Run `dh apply` to replace the environment's routing and
`dh routing` to check it. Keep existing sources and connections in the file.
For a local stack running with `bun run dev`, use a localhost URL and pass
`--local` to every command. Publishing requires the API. The standalone
`dh dev` simulator only handles test traffic.

Share the key from **Endpoints** through a secure channel. For your own
receiver, load it directly into its environment.

```bash
export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination acme.billing)"
```

[Verify the raw body](/docs/signed-deliveries) before processing it. Deduplicate
on `webhook-id`, which stays the same across retries and manual replay.

## Publish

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

Open **Activity**, choose **Outgoing** under **Origin** and select the
event to inspect each endpoint's response and next retry. Or run

```bash
dh requests deliveries <request-id> --json
dh deliveries replay <failed-delivery-id>
dh deliveries get <failed-delivery-id> --json
```

Replay just the failed delivery after fixing the receiver. Every attempt
uses the current URL for that destination, or its last known URL if removed.
Unsubscribing stops new events. Cancel pending deliveries separately
before retiring a URL. Each new delivery counts towards usage.
