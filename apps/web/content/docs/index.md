---
title: Introduction
description: What Durablehooks does, the few words it uses, and the ways to use it.
---

Receive webhooks from providers and send signed events to customers.
Track delivery attempts in Activity and replay individual failures.

- [Receive a test webhook](/start) in your browser or [start from the terminal](/docs/cli#start-without-an-account).
- [Test locally](/docs/local-development) with a signed example or your own JSON. No account required.
- [Give a coding agent the setup prompt](/docs/local-development#with-a-coding-agent) to implement and test a handler in your project.
- [Receive your first hosted webhook](/docs/quickstart) and follow it through to your app.
- [Send webhooks to customers](/docs/sending) from your application or [build a publisher with an agent](/docs/sending#with-a-coding-agent).

## The words

### Where webhooks arrive

- **Workspace**: where a team works. It has members and holds
  environments.
- **Environment**: a place webhooks are sent to, such as `production` or
  `staging`, with its own ingest address, routing and webhooks. Nothing is
  shared between two.
- **Ingest address**: the URL you give a provider. Everything posted under
  it is stored in the environment.
- **Source**: where webhooks come from, named by the first part of the path
  after the ingest address. Webhooks posted to `<ingest address>/stripe` are
  the source `stripe`. A source needs no setting up, and can be told to
  check that each of its webhooks was signed by its provider.

### Where they go

- **Destination**: a URL of your app that webhooks are delivered to.
- **Connection**: sends one source's webhooks to one destination. An
  environment's connections are its routing.

### What is kept

- **Request**: one webhook as it was received, with its method, path,
  headers and body.
- **Delivery**: one request on its way to one destination. A request whose
  source is connected to three destinations has three deliveries.
- **Attempt**: one try at sending a delivery, and what your app answered.

## Three ways in

- **The dashboard**, at [/app](/app), shows what each
  environment received and delivered, and holds its settings.
- **The CLI**, `dh`, does the same from a terminal or a CI job. See
  [the CLI reference](/docs/cli).
- **The API** is what both of them use.

Start with the [Quickstart](/docs/quickstart).
