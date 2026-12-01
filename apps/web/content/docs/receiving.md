---
title: Receiving webhooks
description: Your environment's ingest address, sources, and what a provider is answered.
---

Everything posted under an environment's ingest address is received and
stored, whether or not it is sent anywhere.

## Your ingest address

The dashboard shows it in two places: under **Settings**, as **Send webhooks
to**, with a button to copy it; and, until the environment has received
anything, in the **Overview**'s **Send your first webhook** card.

Each environment has its own address. It ends in a random name that cannot
be guessed, and is not a secret: anyone who has it can send the environment
webhooks, and nothing more.

## Sources

Add a source to the end of the address and give that to the provider:
`<ingest address>/stripe` for Stripe, `<ingest address>/github` for GitHub.
The first part of the path after the address names the source; anything
after it is kept as the request's path.

A source needs no setting up. A source name is lower-case letters, digits,
`-` and `_`, up to 63 characters. **Connections** lists each source under
**Sources**, with the address it is sent to; open one for its own screen.
One that routing does not name is marked **Not in routing**, with **Add
to config**, which shows the line that sends it somewhere.

A source can also check that each of its webhooks was signed by its
provider, and hold back any that was not: see
[Verifying signatures](/docs/verifying-signatures).

## What the provider is answered

The provider is answered as soon as the webhook is stored, before it is
delivered anywhere. Your app's answer is not passed back.

| Status | When                                                                                               |
| ------ | -------------------------------------------------------------------------------------------------- |
| `200`  | The webhook is stored.                                                                             |
| `401`  | The webhook is stored and held: its source verifies, and it failed the check. It is not delivered. |
| `403`  | The environment is suspended. Nothing is stored; sending it again later is safe.                   |
| `404`  | The address names no environment.                                                                  |
| `405`  | The method is not one a webhook is sent with.                                                      |
| `413`  | The body is larger than 5 MiB.                                                                     |
| `503`  | The webhook was not stored. Sending it again is safe.                                              |

A webhook may be sent with `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`
or `OPTIONS`.

## From the terminal

```bash
dh routing        # each connected source's address
dh send stripe    # post a test event, as a provider would
dh trigger stripe # a test event signed with the source's own secret
```

See [the CLI reference](/docs/cli#sending-a-test-webhook) for its body and
headers, and [Verifying signatures](/docs/verifying-signatures#sending-a-test-event)
for a signed test event.
