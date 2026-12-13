---
title: Durablehooks vs Convoy for self-hosting
description: Compare operating a webhook gateway in your network with running one in your Cloudflare account.
---

Start with where the payload can travel. [Convoy](https://www.getconvoy.io/self-hosted) offers a self-hosted gateway you can run inside your own network. Durablehooks runs on Cloudflare Workers and Durable Objects in your Cloudflare account.

## Decide who operates each part

| Question                                | Convoy                                                    | Durablehooks                                                              |
| --------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------- |
| Where can I evaluate it?                | Local Docker installation                                 | Local Workers simulator                                                   |
| What should I evaluate?                 | Community vs Premium features, infrastructure and support | One workspace, multiple environments, Cloudflare usage and key management |
| What if users need their own interface? | Review Premium branding and portal options                | Test the team dashboard and your own customer integration                 |

Review the [Durablehooks self-hosting guide](https://github.com/durablehooks/durablehooks/blob/main/SELFHOST.md) before deciding. The local development server disables sign-in. Keep it private. A production installation needs secure key storage, verified owner access and email delivery.

## Run a migration rehearsal

On each isolated installation, connect a test source to two disposable endpoints. Stop one receiver, send a signed example and confirm the healthy endpoint succeeds. Restore the other receiver, recover its delivery and count business actions. Then rotate a test signing key and check whether an event sent during rotation still verifies.

Document who owns backups and recovery. Before moving live traffic, reproduce your required filters, check outbound network access and drain pending deliveries on the old gateway. [Test duplicate handling](/docs/guides/duplicates) across the cutover.

Compared on 13 December 2026.
