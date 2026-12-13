---
title: Durablehooks vs ngrok for local webhooks
description: Decide whether you need a public tunnel, a signed offline example or a managed webhook listener.
---

Use ngrok when the caller needs the response from your laptop, such as an endpoint challenge. Use Durablehooks when you need a stored webhook you can deliver again after fixing your handler.

## Expose a local server

With [ngrok](https://ngrok.com/docs) configured, run

```bash
ngrok http 3000
```

Append your handler path to the HTTPS URL. The provider calls your app through the tunnel. Restrict access to the routes you intend to expose and close the tunnel when finished.

## Forward only webhook deliveries

With Durablehooks, [connect a local destination](/docs/local-development#receive-real-webhooks) and leave this running in that environment.

```bash
dh listen
```

The provider posts to Durablehooks. Your listener handles the delivery to the configured route. The provider receives the [ingest response](/docs/receiving), so a 503 from your app appears in Activity separately.

## Decide what to pay for

[ngrok](https://ngrok.com/pricing) meters HTTP requests and traffic on its free plan. Durablehooks [meters hosted deliveries](/docs/plans-and-usage) by destination and body size. For generated events, [dh dev](/docs/guides/localhost) runs locally for free with no public URL.

To switch, keep the local handler path, create a source and change the sandbox provider URL. Verify the new signing secret and confirm a real delivery before closing the tunnel. Keep a direct route for any synchronous callbacks.

Compared on 13 December 2026.
