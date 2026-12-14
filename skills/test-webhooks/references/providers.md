# Provider examples

Use an event the route handles. Choose built-in fixtures from `dh events <source> --json`.
When a test depends on provider headers, use the named fixture. For a full
sequence that preserves those headers across attempts use local MCP
`test_webhook`.

| Source  | Example               | What to observe                                                                                                                               |
| ------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe  | `invoice.paid`        | Verify the raw bytes and `Stripe-Signature` with the generated Stripe key. The same event ID must yield one credit for the synthetic invoice. |
| GitHub  | `push`                | Verify `X-Hub-Signature-256` before dispatch. Check that a repeated `X-GitHub-Delivery` queues one build in the test worker.                  |
| Polar   | `subscription.active` | Verify the Standard Webhooks signature. Check that the same `webhook-id` grants access once.                                                  |
| Shopify | `orders/paid`         | Verify the signed body. Check one fulfilment request for the synthetic order.                                                                 |

For Stripe, reuse the same file to preserve the event ID. For providers
with a generated transport ID, use the local MCP check to preserve it
across deliveries. Separate triggers can change that ID. For a provider
whose check covers only a token, editing the body cannot invalidate it.
Use a signed control and `--fault unsigned` instead. Report tampering as
inapplicable for that scheme.

If the handler fetches provider resources, stub the lookup with matching
synthetic IDs before testing. If a built-in fixture cannot address the
required test record, adapt synthetic values privately in the temporary
file and use the CLI path. Never substitute real customer data.
