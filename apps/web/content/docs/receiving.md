---
title: Receiving webhooks
description: Find the URL to give a provider and understand the HTTP response it gets.
---

Open **Receive → Incoming events** and copy the **Capture URL** to inspect a sample. Anyone with this URL can post. Requests appear as **Captured** until you set up forwarding and verification.

## Your ingest address

For a configured provider, copy its source URL in **Sources**. To build one yourself, find **Send webhooks to** in **Settings** and append a source name.

## Sources

A request to `<ingest address>/stripe/events` has source `stripe` and path `/stripe/events`. The first path segment must start with a lowercase letter or digit and may include hyphens and underscores. The limit is 63 characters. Requests without a valid source are stored without routing.

Open a **Not connected** source and choose **Connect** to [forward events](/docs/routing). [Enable verification](/docs/verifying-signatures) to hold invalid requests.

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
