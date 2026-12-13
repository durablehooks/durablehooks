---
title: Introduction
description: Receive your first webhook, test a handler or send events to customers.
---

## Three ways in

| I want to                 | Start here                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------- |
| See what a provider sends | [Get a test URL](/start) and send a sample                                             |
| Build a handler           | [Test locally](/docs/local-development) or [use a coding agent](/docs/guides/agents)   |
| Send events to customers  | [Add a subscriber](/docs/sending) or [use an agent](/docs/sending#with-a-coding-agent) |

## Where webhooks arrive

A **workspace** holds your team’s **environments**. Each environment has its own URL, routing and history. The first part of the path after that URL names the **source**, such as `stripe`.

## Where they go

A **connection** sends a source’s webhooks to a **destination**, the URL of your app. [Connect your first provider](/docs/quickstart).

## What is kept

One incoming **request** sent to two destinations creates two **deliveries**. Each try is an **attempt**. Open [Activity](/docs/inspecting) to see which attempts succeeded.

[Provider tutorials](/docs/guides) · [CLI reference](/docs/cli) · [Webhook tools](/tools)
