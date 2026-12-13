---
title: Test webhooks on localhost
description: Choose between an offline example, a temporary test URL and forwarding real webhooks to a local server.
---

## I just want to see the payload

[Get a test URL](/start), paste it into a sender’s sandbox and send a sample. The temporary inbox is for inspection. Anyone with the URL can post. Keep customer data out.

## I have a handler and no public URL

Start with a Stripe route at `/billing`. [Install the CLI](/docs/cli#install-the-cli) and run

```bash
dh dev stripe --to localhost:3000/billing
```

Run the printed export before starting your app. Use that key for [Stripe verification](/docs/guides/stripe). In another terminal in the same project, simulate a paid invoice without charging a card.

```bash
dh trigger stripe invoice.paid --dev
dh inspect latest
```

A 404 usually means the path is wrong. A connection error means the handler may be stopped or on another port. Correct it and repeat with a disposable test record.

## I need a real provider event

[Connect a local environment](/docs/local-development#receive-real-webhooks). Give the provider its source URL and configure the destination for your laptop. Run these in the selected environment.

```bash
dh listen
```

Leave that terminal open. Run `dh listener` in another to confirm which machine receives events. Only one machine listens per environment. Send a sandbox event and compare the provider’s response with your app’s response in **Activity**. [Why can they differ?](/blog/replay)
