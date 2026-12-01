---
title: Introduction
description: What Durablehooks does, the few words it uses, and the ways to use it.
---

Durablehooks receives webhooks from the services you use, stores every one,
and delivers it to your apps. You can see each webhook as it arrived, and
what came of sending it on.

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

- **The dashboard**, at [/app](/app), is where to start. It shows what each
  environment received and delivered, and holds its settings.
- **The CLI**, `dh`, does the same from a terminal or a CI job. See
  [the CLI reference](/docs/cli).
- **The API** is what both of them use.

Start with the [Quickstart](/docs/quickstart).
