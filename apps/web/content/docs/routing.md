---
title: Routing
description: Connections, destinations and fan-out, what the Connections screen shows, and how routing is set today.
---

An environment's routing is its connections: each one sends one source's
webhooks to one destination, a URL of your app.

## The Connections screen

**Connections** says which version of routing is applied and when (where
it comes from on hover), and **dh apply** copies the command that applies
it. Before any routing is applied it says **Nothing applied yet**, and
webhooks are stored and sent nowhere.

It opens on **Where webhooks go**, a map of the last day: each source the
routing names on one side, each destination on the other, and a line for
each connection. A source says how many webhooks it received and how it
stands with verification, with what puts it right (**Set up**, **Set its
secret**, **Open**). A destination says its address (a machine's marked
**via dh listen**), how it stands, in the Overview's words (**Healthy**,
**Retrying**, **Failing**, **Failed** or **No deliveries**), how many were
delivered and what it last answered, such as `0 of 12 delivered · last
answer 503`. A route to a destination that is failing, or whose
deliveries ran out of retries, is drawn red and dashed. A destination no
source is connected to is marked **Not connected**.

A source that sent webhooks in the last day but that the routing does not
name is drawn after the others, dashed, with **Add to config**: it shows
the line to add to `connections` in the config file and the `dh apply`
command, each to copy.

Below the map are the two ends, each a table:

- **Sources**, marked **Incoming**: where providers send webhooks. Each
  source the routing names and the fifty busiest others a webhook came
  from in the last day (a line under them says how many more there were),
  with the address to give the provider, how it stands with
  [verification](/docs/verifying-signatures) and its secret, which is the
  provider's (**Stripe signing secret ending a2ed**, or **No secret** and
  what becomes of its webhooks),
  what it received in the last day, how many are held, and what puts it
  right: **Set up verification**, **Set its secret**, **Open**, or **Add to
  config** for a source **Not in routing**. Open one for its own screen.
- **Destinations**, marked **Outgoing**: where webhooks are delivered,
  the one that most needs you first. Each with its URL, the sources sent
  to it, its health and last answer, and its **Durablehooks signing
  secret**, which your app checks each delivery with
  ([Signed deliveries](/docs/signed-deliveries)): **Reveal** and **Roll**.
  **Verify in your code**, under them, opens on the code that does it.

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

Webhooks are sent from the cloud, so a destination must be a public
address on the internet. Routing is refused, and the routing in force left
as it was, when a destination's URL is:

- `localhost`, a name under `.localhost`, or a loopback address such as
  `127.0.0.1` or `[::1]`;
- a private, link-local or shared address (`10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16`, `fc00::/7`,
  `fe80::/10`), or one kept for documentation, multicast or other special
  use, however the address is written;
- a name with no dot, or under a top-level domain that is never public,
  such as `.internal`, `.local`, `.lan` or `.test`;
- written with a user name or password (`https://user:pass@...`).

The refusal names the destination and says why. To deliver to an app on
your own machine, or on your own network, mark the destination
`via: "listen"` and run `dh listen`: your machine sends it, so it can be on
`localhost` ([Local development](/docs/local-development)). The port is
yours to choose, and redirects are never followed.

A destination applied before this was checked is not sent to either: each
attempt is recorded as not sent, with the reason, and retried as any
failed attempt is. Once the URL is put right the next retry goes there; a
delivery whose retries ran out goes there when you
[replay it](/docs/deliveries#replay). Marking the destination
`via: "listen"` applies only to webhooks received from then on: the ones
already waiting are still sent by the cloud, to the destination's URL, so
they stay refused for as long as that URL is not public.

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
