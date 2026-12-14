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

## My webhook failed

- [Why does Stripe work locally but fail in production?](/docs/guides/stripe#why-does-my-stripe-webhook-work-locally-but-fail-in-production)
- [How do I replay a failed Shopify webhook?](/docs/guides/shopify-replay)
- [How do I receive webhooks behind a firewall?](/docs/guides/localhost#how-do-i-receive-webhooks-behind-a-firewall)

## I want to try a delivery

- [Test a Stripe subscription without paying](/docs/guides/stripe-subscriptions).
- [Receive Shopify webhooks on Cloudflare Workers](/docs/guides/cloudflare-workers).

- [Test a webhook on localhost](/docs/guides/localhost) or [generate a sample in your browser](/tools/payload-generator).
- [Use a coding agent](/docs/guides/agents) or [test webhooks in GitHub Actions](/docs/guides/ci).
- [Send one event to two apps](/docs/guides/fan-out) and [test webhook idempotency](/docs/guides/duplicates).
- [Send signed webhooks to your customers](/docs/sending).
