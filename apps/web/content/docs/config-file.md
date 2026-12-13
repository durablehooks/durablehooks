---
title: Config file
description: Define sources, destinations and connections in durablehooks.config.ts.
---

`dh apply` replaces routing in the selected environment. Include every route you want to keep. Check the target and review changes before applying.

```text [Agent prompt]
Review durablehooks.config.ts against the routes in this project. List sources, verification methods, destinations and any unintended fan-out. Flag missing checks and credentials in URLs without showing values. Suggest a minimal diff. Stay local and do not run dh apply.
```

```ts [durablehooks.config.ts]
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  sources: {
    stripe: { verify: "stripe" },
  },
  destinations: {
    app: { url: "https://example.com/webhooks" },
    audit: { url: "https://audit.example.com/in", timeoutSeconds: 10 },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "stripe", destination: "audit" },
  ],
});
```

## Outgoing destinations

A key such as `acme.billing` names the customer and endpoint, separated
by a dot. Give it a URL and an `events` list of exact event types.
Leave it out of `connections`. See [Send webhooks](/docs/sending).

## Sources

`sources` is optional. Each key is a source's name, and says how that
source's webhooks are [verified](/docs/verifying-signatures). A source
needs no entry to be connected, and an entry needs no connection.

| Field    | What it says                                                                       |
| -------- | ---------------------------------------------------------------------------------- |
| `verify` | How its webhooks are checked. Left out, they are not checked, and nothing is held. |

`verify` is one of:

- a provider's name: `"stripe"`, `"github"`, `"shopify"`,
  `"standard-webhooks"`, `"svix"`, `"gitlab"` or `"polar"`;
- a provider, with how it is run: `{ as: "stripe", mode: "report" }`.
  `mode` is `"enforce"` (the default: what fails is held) or `"report"`
  (what fails is delivered anyway, marked as failed). `toleranceSeconds`,
  a whole number of seconds from 1, changes how far from its arrival a
  signed time may be, for the providers that sign one (`stripe`,
  `standard-webhooks`, `svix`; 300 if left out);
- a pattern written out, for a sender none of those covers:
  `{ as: "hmac", algorithm, encoding, signature, signed, ... }`,
  `{ as: "token", header }` or `{ as: "basic" }`, each with an optional
  `mode`. Their settings are in
  [Verifying signatures](/docs/verifying-signatures#a-sender-of-your-own).

The file never holds a secret: a source's secret is set in the dashboard,
or with `dh secrets set`.

## Destinations

Each key of `destinations` is a destination's name.

| Field            | What it says                                                                                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`            | The `http` or `https` URL webhooks are delivered to: a public address, unless `via` is `"listen"`.                                                                                                                                  |
| `timeoutSeconds` | How long the destination has to answer, a whole number of seconds from 1 to 30. 30 if left out.                                                                                                                                     |
| `retries`        | How many times a failed delivery is tried again, a whole number from 0 to 20 (up to 9 on [Free](/docs/plans-and-usage)). 9 if left out, [about a day](/docs/deliveries#retries); past 9, each one 8 hours after the last; 0, never. |
| `via`            | `"listen"` to have the machine running `dh listen` send it, instead of the cloud. Left out, the cloud sends it.                                                                                                                     |

## Connections

| Field         | What it says                           |
| ------------- | -------------------------------------- |
| `source`      | The source whose webhooks are sent.    |
| `destination` | One of the names under `destinations`. |

Source and destination names are lower-case letters, digits, `-` and `_`,
start with a letter or a digit, and are at most 63 characters long, under
`sources` as in connections.

## What is checked

`defineConfig` types the file, so a connection to a destination that is not
defined is an error in your editor. `dh apply` checks the file again, the
way the environment will, and refuses the whole file, changing nothing,
when:

- it sets a key the file does not take, anywhere: `source` for `sources`,
  `verfiy` in a source, `timeoutSecond` in a destination, or a misspelt
  setting inside `verify`. Each is named, with where it is and the keys
  that can be set there, since a key dropped without a word would leave a
  source unverified or a destination on the default timeout. The service
  refuses such a key in a source too, whatever client applies the
  routing;
- a destination's `url` is not `http` or `https`;
- a `timeoutSeconds` is not a whole number from 1 to 30;
- a `retries` is not a whole number from 0 to 20;
- a connection names a destination that is not defined;
- a connection is listed twice;
- a source's or a destination's name is not well formed;
- a source's `verify` names no provider or pattern, or its settings do not
  hold together (an HMAC that does not sign the body, say, or a
  `toleranceSeconds` for a provider that signs no time). The refusal names
  the source and says what is wrong.

The service also refuses a destination the cloud sends to whose `url` is
not a public address on the internet: `localhost`, a loopback or private
address, a name such as `printer.local`, or a URL with a password in it
([which are refused](/docs/routing#destinations)). The refusal names the
destination, as `destinations.<name>.url`, and for `localhost` says to add
`via: "listen"`, which the check leaves alone.

## Applying it

```bash
dh apply                       # durablehooks.config.ts in this directory
dh apply -c staging.config.ts  # another file
dh routing                     # what is applied now
```

The file replaces the routing as a whole: what is applied is exactly the
file. A destination or connection added in the dashboard since the file
was last applied must be in it too, or `dh apply` refuses it and prints
the lines to add; `dh apply --force` applies it anyway and removes them
(see [Routing](/docs/routing#when-the-config-file-is-behind)).
