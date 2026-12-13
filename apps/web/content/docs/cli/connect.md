---
title: dh connect
description: Connect your provider with the Durablehooks CLI.
---

Choose a test environment and check it with `dh whoami`. For Stripe, use
the provider name to require a Stripe signature on every request. Use the latest CLI for these examples.

```bash
dh whoami
dh connect stripe --destination billing --url https://example.com/billing
```

Register the returned URL with Stripe in a sandbox. Durablehooks holds
incoming webhooks until you enter the endpoint's signing secret in the
terminal. Replace the example URL with your own handler before connecting.

```bash
dh secrets set stripe
```

Send a test event to your connected app, then open its timeline.

```bash
dh trigger stripe invoice.paid --hosted --wait --json
dh timeline <request-id> --summary --json
dh attempt <delivery-id> <attempt-id>
dh deliveries count --status failed
dh deliveries get <delivery-id> --json
```

Tests reach the source's real destinations. After fixing a failed delivery,
confirm the endpoint and check for side effects before running
`dh deliveries replay <delivery-id> --json`.

Use `--source` to name a second source from the same provider. Use
`--destination` to name a different endpoint. Omit `--url` and `--listen`
to reuse a destination by name.

For another sender, choose a [signing method](/docs/verifying-signatures#providers).

```bash
dh connect custom --source analytics --verify standard-webhooks --destination events --url https://example.com/events
```

The route and its check take effect together. An existing source must
already enforce that method. Use `--verify none` only if your app
authenticates requests or the source already has its own check. This adds
no check and leaves existing checks in place.

`dh trigger --wait` observes the first attempt on each new delivery for
up to 12 seconds per delivery. The command exits 1 when there are no
destinations, a wait expires or a destination has yet to succeed.
Managed retries can continue. A held request reports the verification
result instead.

Managed replay confirms the service accepted the request. `dh deliveries
replay` says the delivery is pending, which attempt comes next and what
the attempt before the replay got. It then prints the `dh deliveries get`
command that shows the new result in the same environment. With `--json`
it returns the reopened delivery, whose `responseStatus` is still the
previous attempt's. CLI 0.0.3 prints that reopened delivery as one line,
so `pending` beside the previous status. The MCP tool `replay_delivery`
returns `accepted` and `deliveryId`.
With a delivery ID, use `get_delivery` for the current status, attempt count
and latest recorded outcome. To see individual attempts, run
`dh deliveries get <delivery-id>` or pass the `requestId` returned by
`get_delivery` or `list_deliveries` to `get_timeline`. Confirm the effect
in your handler before replaying again.

Read a full timeline or attempt privately,
as it can include URLs and response data.

`dh attempt` shows the response's status, headers and body as text. JSON
is laid out and a long body is cut. A body that is not text is described
by its size. `--json` keeps the API's encoding, with the body in base64.
The text view hides header values that look like credentials, and the
URL's user name, password and query values, including in a `Location`
header. It also replaces characters a terminal would act on or reorder.
CLI 0.0.3 prints the API's JSON answer instead.
