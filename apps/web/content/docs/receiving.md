---
title: Receiving webhooks
description: Your environment's ingest address, sources, and what a provider is answered.
---

Everything posted under an environment's ingest address is received and
stored, whether or not it is sent anywhere.

## Your ingest address

The dashboard shows it under **Settings**, as **Send webhooks to**, with a
button to copy it; and on **Get started**, under **Send a webhook**, in the
`curl` command and, with a source on the end, as the address to give a
provider.

**Webhooks** offers a **Capture URL** beside its title: the address with a
source routing does not use yet (`inbox`, or `inbox-2` and so on), ready
to copy and send anything to. What arrives there is kept and listed as
**Captured**, not forwarded or verified, until you connect that source.
`dh inbox` prints the same URL.

Each environment has its own address. It ends in a random name that cannot
be guessed, and is not a secret: anyone who has it can send the environment
webhooks, and nothing more.

## Sources

Add a source to the end of the address and give that to the provider:
`<ingest address>/stripe` for Stripe, `<ingest address>/github` for GitHub.
The first part of the path after the address names the source. The whole
path after the address is kept as the request's path, source included: a
webhook posted to `<ingest address>/stripe/events` has the source `stripe`
and the path `/stripe/events`.

A source needs no setting up. A source name is lower-case letters, digits,
`-` and `_`, starting with a letter or digit, up to 63 characters. A
webhook whose path does not start with one is still stored, with no
source, so routing never sends it anywhere. **Connections** lists each source under
**Sources**, with the address it is sent to; open one for its own screen.
One that routing does not name is marked **Not connected**, with
**Connect**, which sends it to a destination.

A source can also check that each of its webhooks was signed by its
provider, and hold back any that was not: see
[Verifying signatures](/docs/verifying-signatures).

## What the provider is answered

The provider is answered as soon as the webhook is stored, before it is
delivered anywhere. Your app's answer is not passed back.

| Status | When                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------- |
| `200`  | The webhook is stored.                                                                               |
| `401`  | The webhook is stored and held: its source verifies, and it failed the check. It is not delivered.   |
| `403`  | The environment is suspended. Nothing is stored; sending it again later is safe.                     |
| `404`  | The address names no environment.                                                                    |
| `405`  | The method is not one a webhook is sent with.                                                        |
| `413`  | The body is larger than 5 MiB.                                                                       |
| `503`  | The webhook was not stored. Sending it again is safe, after the `Retry-After` it carries (1 second). |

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
