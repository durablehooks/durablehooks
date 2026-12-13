---
title: Webhook tutorials
description: Choose a provider, test a handler on localhost or recover a failed delivery.
---

## I need to verify a webhook

| Sender                                              | First thing to check                    |
| --------------------------------------------------- | --------------------------------------- |
| [Stripe](/docs/guides/stripe)                       | Did the JSON parser change the body?    |
| [GitHub](/docs/guides/github)                       | Is the SHA-256 header present?          |
| [Shopify](/docs/guides/shopify)                     | Are you comparing Base64 or hex?        |
| [Polar](/docs/guides/polar)                         | Is this the key for the right endpoint? |
| [Standard Webhooks](/docs/guides/standard-webhooks) | Did you include the ID and timestamp?   |
| [GitLab](/docs/guides/gitlab)                       | Is the secret token set?                |

For senders using Svix, follow the [Clerk and Next.js](/docs/guides/clerk) or [Resend and Node.js](/docs/guides/resend) walkthrough.

## I want to try a delivery

- [Test a webhook on localhost](/docs/guides/localhost) or [generate a sample in your browser](/tools/webhook-payload-generator).
- [Use a coding agent](/docs/guides/agents) or [run the same checks in CI](/docs/guides/ci).
- [Send one event to two apps](/docs/guides/fan-out) and [handle duplicates](/docs/guides/duplicates).
- [Send signed webhooks to your customers](/docs/sending).
