---
title: Routing
description: Connections, destinations and fan-out, what the Connections screen shows, and how routing is set today.
---

An environment's routing is its connections: each one sends one source's
webhooks to one destination, a URL of your app.

## The Connections screen

**Connections** shows the routing in three sections, with when it was last
applied: **Sources**, each source the routing names and the fifty busiest
others a webhook came from in the last day (a line under them says how
many more there were), with the address it is sent to and how it is
[verified](/docs/verifying-signatures); **Destinations**, each with its
URL and its [signing secret](/docs/signed-deliveries); and
**Connections**, which source goes to which destination. Before any
routing is applied it says **Nothing applied yet**, and webhooks are
stored and sent nowhere.

:::Callout{tone="note" title="Routing is read-only in the dashboard"}
The dashboard shows routing but cannot change it yet. Today routing is set
from a config file with `dh apply`, as below.
:::

## Fan-out

A source can be connected to several destinations, and a destination can
take several sources. Each webhook gets one delivery per destination its
source is connected to, and each delivery succeeds or fails on its own.

A webhook whose source no connection names is still stored, and its page
says **Sent nowhere**.

## Destinations

A destination is an `http` or `https` URL. It may say how long it has to
answer, from 1 to 30 seconds; 30 if it does not say. An app slower than that
is recorded as timed out.

## Setting routing

Write the routing in a config file, then apply it to the environment:

```ts [durablehooks.config.ts]
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    app: { url: "https://example.com/webhooks" },
    audit: { url: "https://audit.example.com/in", timeoutSeconds: 10 },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "stripe", destination: "audit" },
    { source: "github", destination: "app" },
  ],
});
```

```bash
dh apply
```

`dh apply` checks the whole file before it changes anything, and the file
replaces the environment's routing as a whole. Each apply is a new version,
which **Connections** shows. To apply from CI, use an
[API key](/docs/api-keys).

The same file says which sources check their webhooks' signatures, under
`sources`: see [Verifying signatures](/docs/verifying-signatures). The
file's fields and the checks are in [Config file](/docs/config-file).

:::Callout{tone="tip"}
New routing decides where later webhooks go: a webhook already received
keeps the deliveries it was given. Each attempt of one is sent to its
destination's URL, with its timeout, as routing has them at that moment.
:::
