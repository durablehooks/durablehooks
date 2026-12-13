---
title: Durablehooks vs Stripe CLI
description: Test Stripe webhook handlers with sandbox objects or offline signed examples.
---

If the handler immediately fetches an invoice from Stripe, use the Stripe CLI. A generated local invoice ID won’t identify an object in your sandbox. If you need to force a bad signature or a duplicate in CI, a local example can be easier to control.

## Exercise the Stripe sandbox

After signing in with the [Stripe CLI](https://docs.stripe.com/webhooks), run

```bash
stripe listen --forward-to http://localhost:3000/billing
```

Configure your handler with the secret the listener prints. In another terminal run `stripe trigger payment_intent.succeeded`. Check the events your handler received and the related sandbox objects.

## Exercise the same route offline

Stop the Stripe listener. With [dh installed](/docs/cli#install-the-cli), run

```bash
dh dev stripe --to localhost:3000/billing
```

Restart your handler with the generated development secret. Stub any Stripe API reads using synthetic data. In the same project, run

```bash
dh trigger stripe payment_intent.succeeded --dev --repeat 2
```

Expect two accepted requests and one payment action. [Investigate a signature failure](/docs/guides/stripe) if the first one fails. These tests use different keys. Neither key replaces the one Stripe issued for a registered HTTPS endpoint.

Compared on 13 December 2026.
