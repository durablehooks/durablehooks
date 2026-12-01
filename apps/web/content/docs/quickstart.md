---
title: Quickstart
description: Receive your first webhook, connect its source to your app, and see it delivered.
---

:::Steps

### Sign in

Open the dashboard at [/app](/app) and sign in, or choose **Create an
account** the first time. Your first sign-in gives you a workspace,
`Personal`, with one environment, `production`, and opens its **Overview**.

### Find your ingest address

A new environment's Overview has a card, **Send your first webhook**, with a
`curl` command that posts to your ingest address. The address is also under
**Settings**, as **Send webhooks to**.

### Send a webhook

Copy the command with **Copy the command** and run it in a terminal. Or give
the address to a provider, with a source on the end: `<ingest address>/stripe`
for Stripe.

### Find it

Open **Requests**. The webhook is there within a few seconds, with its source
and size; the list stays up to date while it is open (**Live**). Select it to
see its headers and body. Its timeline says **No connection for stripe**
at **Route**, and **Sent nowhere**: its source is not connected to anything
yet.

### Connect the source to your app

Connecting a source to your app cannot be done in the dashboard yet: you
write it in a config file and apply it with `dh`, the CLI.

```ts [durablehooks.config.ts]
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    app: { url: "https://example.com/webhooks/stripe" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

```bash
dh login --api-url <api address>
dh apply
```

**Connections** then shows `stripe` and where it goes, under **Where
webhooks go**, and how each destination stands. [Routing](/docs/routing)
covers this in full.

### See it delivered

Send another webhook to `<ingest address>/stripe`. Its page under
**Requests** now has a lane on its timeline for `app`, with each attempt;
choose one to see what your app answered.

:::

## Next

- [Receiving webhooks](/docs/receiving): what a provider is answered, and
  the limits.
- [Verifying signatures](/docs/verifying-signatures): check that each
  webhook came from its provider, and hold back what did not.
- [Deliveries](/docs/deliveries): what each status means.
- [Inspecting requests](/docs/inspecting): the Requests list, its filters,
  and the Overview's numbers.
