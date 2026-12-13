---
title: Verify Resend webhooks in Node.js
description: Check Svix headers and prevent duplicate bounce notifications in a Resend webhook handler.
---

For an `email.bounced` event, first decide what should happen once. For example, flag the message for review without creating another support ticket for the same bounce.

## Verify before reading the event

Copy the signing secret for this webhook from Resend. Keep it separate from the API key you use to send email. Read the unparsed request body as text and pass it to [Resend’s webhook verifier](https://resend.com/changelog/managing-webhooks-via-api).

| Verifier input      | Value                               |
| ------------------- | ----------------------------------- |
| `payload`           | Original text, including whitespace |
| `headers.id`        | `svix-id`                           |
| `headers.timestamp` | `svix-timestamp`                    |
| `headers.signature` | `svix-signature`                    |
| `webhookSecret`     | The endpoint signing secret         |

Reject requests that fail verification. For accepted events, use the verified message ID to recognise retries. Keep different event types for the same email distinct.

## Test recovery

If you route through Durablehooks, choose the [Svix preset](/docs/verifying-signatures#providers) on the source. Check a test event in **Activity**. Replay one delivery to a sandbox handler and check the ticket count. A replay should leave it unchanged. [Test a lost response](/docs/guides/duplicates) as well.
