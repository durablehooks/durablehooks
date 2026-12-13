---
title: dh send
description: Sending a test webhook with the Durablehooks CLI.
---

:::CodeGroup

```bash [Test event]
dh send stripe
```

```bash [Body and headers]
dh send stripe -d '{"type":"payment_intent.succeeded"}' \
  -H 'stripe-signature: t=1,v1=abc'
```

```bash [From a file]
dh send github -d @push.json   # -d - reads standard input
```

:::

`dh send` posts to the environment's ingest address as a provider would.
With no `-d`, the body is a small JSON test event. The body is sent as
`application/json` unless a `-H` sets `content-type`. `dh` asks the API
where its ingest is, so there is no address to give.

It prints the request and its deliveries as rows (`Received    req_...
verified (stripe)`, then `Deliveries  dlv_...`). For a source that
verifies, that is the verdict; a webhook ingest held (`401`) is printed
as `Held`, with the reason and the command that checks it again, and
exits with 1. To send one signed with the source's own secret, use
[`dh trigger`](/docs/cli/trigger).
