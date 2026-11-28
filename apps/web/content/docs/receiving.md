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
`-` and `_`, up to 63 characters. **Connections** shows the address of each
source that is connected.

## What the provider is answered

The provider is answered as soon as the webhook is stored, before it is
delivered anywhere. Your app's answer is not passed back.

| Status | When                                                  |
| ------ | ----------------------------------------------------- |
| `200`  | The webhook is stored.                                |
| `404`  | The address names no environment.                     |
| `405`  | The method is not one a webhook is sent with.         |
| `413`  | The body is larger than 5 MiB.                        |
| `503`  | The webhook was not stored. Sending it again is safe. |

A webhook may be sent with `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`
or `OPTIONS`.

## From the terminal

```bash
dh routing                                # each connected source's address
dh send stripe --ingest-url <ingest address>   # post a test event, as a provider would
```

`dh send` needs the ingest address given to it: see
[the CLI reference](/docs/cli#sending-a-test-webhook).
