---
title: Config file
description: durablehooks.config.ts, the file dh apply makes an environment's routing, and how it is checked.
---

The config file states an environment's [routing](/docs/routing): its
destinations and its connections. `dh apply` reads it, checks it, and makes
it the routing of the environment `dh` acts on.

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
  ],
});
```

## Destinations

Each key of `destinations` is a destination's name.

| Field            | What it says                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `url`            | The `http` or `https` URL webhooks are delivered to.                                                            |
| `timeoutSeconds` | How long the destination has to answer, a whole number of seconds from 1 to 30. 30 if left out.                 |
| `via`            | `"listen"` to have the machine running `dh listen` send it, instead of the cloud. Left out, the cloud sends it. |

## Connections

| Field         | What it says                           |
| ------------- | -------------------------------------- |
| `source`      | The source whose webhooks are sent.    |
| `destination` | One of the names under `destinations`. |

Source and destination names are lower-case letters, digits, `-` and `_`,
start with a letter or a digit, and are at most 63 characters long.

## What is checked

`defineConfig` types the file, so a connection to a destination that is not
defined is an error in your editor. `dh apply` checks the file again, the
way the environment will, and refuses the whole file, changing nothing,
when:

- a destination's `url` is not `http` or `https`;
- a `timeoutSeconds` is not a whole number from 1 to 30;
- a connection names a destination that is not defined;
- a connection is listed twice.

## Applying it

```bash
dh apply                       # durablehooks.config.ts in this directory
dh apply -c staging.config.ts  # another file
dh routing                     # what is applied now
```

The file replaces the routing as a whole: what is applied is exactly the
file.
