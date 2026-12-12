---
title: Routing
description: Connections, destinations and fan-out, what the Connections screen shows, adding a destination from the dashboard, and setting routing from a config file.
---

An environment's routing is its connections: each one sends one source's
webhooks to one destination, a URL of your app.

## The Connections screen

**Connections** says which version of routing is in force and when it
came into force: each change is a new version, whether applied from the
config file or added here. **dh apply** copies the command that applies
the config file, and **Add destination** adds a destination (see
[Adding a destination](#adding-a-destination)). Before there is any routing
it says **Nothing applied yet**, and webhooks are stored and sent nowhere.

It opens on **Where webhooks go**, a map of the last day: each source the
routing names on one side, each destination on the other, and a line for
each connection. A source says how many webhooks it received. A
destination (a machine's drawn with a terminal) says how it stands, in
the Overview's words (**Healthy**,
**Retrying**, **Failing**, **Failed**, **Unknown** or **No deliveries**), how many were
delivered and what it last answered, such as `0 of 12 delivered · last
answer 503`. A route to a destination that is failing, or whose
deliveries ran out of retries, is drawn red and dashed. A destination no
source is connected to is marked **Not connected**.

Of the sources that sent webhooks in the last day but that the routing
does not name, the three busiest are drawn after the others, dashed,
**Not in routing**; the Sources table below lists the rest. Each one's
row there has **Connect**, which sends it to a destination. The map offers nothing
to do; the tables below do.

Below the map are the two ends, each a table:

- **Sources**: where providers send webhooks. Each source the routing
  names and the fifty busiest others a webhook came from in the last day
  (a line under them says how many more there were), with the address to
  give the provider, how it stands with
  [verification](/docs/verifying-signatures) (**Held** and how many, for
  one) and its secret, which is the provider's (**Stripe signing secret
  ending a2ed**, or what becomes of its webhooks with none), and what puts
  it right: **Set up verification**, **Set its secret**, **Open**, or
  **Connect** for a source **Not in routing**. Open one for its own
  screen. What each received in the last day is on the map.
- **Destinations**: where webhooks are delivered, the one that most needs
  you first. Each with its URL (and **via dh listen** for a machine's) and
  its **Signing secret**, which is ours, and which your app checks each
  delivery with ([Signed deliveries](/docs/signed-deliveries)): **Reveal**
  and **Roll**. How each stands is on the map. **Verify in your code**,
  under them, opens on the code that does it. A destination marked
  **Not in config** was added here, and the config file does not have it
  yet (see [When the config file is behind](#when-the-config-file-is-behind)).

## Adding a destination

The dashboard adds a destination and connects a source to it, one at a
time, beside the routing in force: nothing else changes.

- **Add destination**, at the top of **Connections**, asks for a source and
  your app's URL. **Connect** adds the destination and connects the source
  to it.
- **Connect**, on a source **Not in routing**, does the same for that
  source.
- **Get started**, on a new environment, connects the source of its first
  webhook (see [Quickstart](/docs/quickstart)).

The destination is named for you: `app`, then `app-2`, `app-3`. A URL
routing already has is the destination it already is, so connecting
another source to it adds no destination. On your own
[local environment](/docs/local-development) the destination is sent
through your machine (`via: "listen"`), so its URL can be on `localhost`.

Changing or removing a destination or a connection, and how a source is
verified, are done in the config file, below.

## Fan-out

A source can be connected to several destinations, and a destination can
take several sources. Each webhook gets one delivery per destination its
source is connected to, and each delivery succeeds or fails on its own.

A webhook whose source no connection names is still stored, and its
timeline says **Not routed**.

## Destinations

A destination is an `http` or `https` URL. It may say how long it has to
answer, from 1 to 30 seconds; 30 if it does not say. An app slower than that
is recorded as timed out. It may also say how many times a failed delivery
is retried (`retries`, from 0 to 20, up to 9 on [Free](/docs/plans-and-usage)); the default schedule's 9 if it does
not say ([Retries](/docs/deliveries#retries)).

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

### When the config file is behind

A destination or connection added in the dashboard is not in your config
file until you add it there. Applying a file that leaves one out would
remove it, so `dh apply` refuses the file, changes nothing, and prints the
lines to add:

```text
Routing refused (unchanged): durablehooks.config.ts leaves out what was added since it was last applied.
Add to destinations:
    app: { url: "https://example.com/webhooks" },
Add to connections:
    { source: "hello", destination: "app" },
Or replace routing, removing them: dh apply --force
```

Add them and apply again, or apply with `--force` to replace routing with
the file as it is, which removes them. Once a file is applied, nothing is
behind it.

On **Connections**, each destination with something the file is behind on
is marked **Not in config**, with **Add to config**: the lines to add to
`destinations` and `connections`, and the `dh apply` command, each to
copy. An environment whose routing was only ever added in the dashboard
has no file to be behind, and nothing is marked.

The same file says which sources check their webhooks' signatures, under
`sources`: see [Verifying signatures](/docs/verifying-signatures). The
file's fields and the checks are in [Config file](/docs/config-file).

:::Callout{tone="tip"}
New routing decides where later webhooks go: a webhook already received
keeps the deliveries it was given. Each attempt of one is sent to its
destination's URL, with its timeout, as routing has them at that moment.
:::
