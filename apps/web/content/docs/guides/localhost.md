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

## How do I receive webhooks behind a firewall?

Give the sender a public Durablehooks source URL. Run `dh listen` on the machine that can reach your local app. The CLI opens an outbound WebSocket and forwards the delivery to the configured local route. No inbound port needs to open on your laptop.

Use a sandbox sender and confirm your network allows forwarding through a hosted service. If outbound WebSockets are blocked, use the offline test above or ask your network administrator about access.

### I need a real provider event

[Connect a local environment](/docs/local-development#receive-real-webhooks). Give the provider its source URL and configure the destination for your laptop. Run these in the selected environment.

```bash
dh listen
```

Leave that terminal open. Run `dh listener` in another to confirm which machine receives events. Only one machine listens per environment. Send a sandbox event and compare the provider’s response with your app’s response under **Receive → Incoming events → Deliveries**. [Why can they differ?](/blog/replay)

- **Offline** → Check the selected environment and outbound connection. A second listener can take over the session.
- **Online, no POST** → Confirm the destination uses `via: "listen"` and the event passed verification.
- **Connection refused** → Check the app’s port from the listener machine. A local delivery gets one attempt. Once the route works, [replay that delivery](/docs/deliveries#replay).
