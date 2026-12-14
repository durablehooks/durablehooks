---
title: How can I test Stripe subscriptions without paying?
description: Trigger a paid invoice and a failed renewal locally, then check a real subscription lifecycle in a Stripe sandbox.
---

If you want to see whether your app grants access twice, send the same signed invoice twice on localhost. If you need to know whether Stripe will send that invoice for your price and billing settings, create a subscription in a Stripe sandbox. Neither test moves real money.

## Will my handler grant access once?

[Start the local Stripe handler](/docs/guides/localhost) with an empty test database and email disabled. In the same project, run these one at a time.

```bash
dh trigger stripe invoice.paid --dev --repeat 2
dh trigger stripe invoice.payment_failed --dev
```

Look up the first invoice by `data.object.id`. Expect two successful responses and one entitlement change. For the failed invoice, expect a successful acknowledgement and no new paid credit. If you get a 400, [check the development signing key and raw body](/docs/guides/stripe).

These are independent samples. They create no Stripe objects. If your handler retrieves the subscription from Stripe, stub that lookup in the test or use the sandbox below.

## Will Stripe send the renewal?

1. In a Stripe sandbox, register a [test endpoint](/docs/local-development#receive-real-webhooks) for `invoice.paid` and `invoice.payment_failed`. Save that endpoint’s signing secret in the test environment.
2. Start a [Billing simulation with a test clock](https://docs.stripe.com/billing/testing). Add a customer to the simulation. Use [Stripe’s test Visa](https://docs.stripe.com/testing) `4242 4242 4242 4242`, a future expiry and any three-digit CVC.
3. Subscribe that customer to a nonzero monthly price with automatic collection and no trial. Wait for the first paid invoice. Record the subscription and invoice IDs.
4. Advance the clock just past renewal. If the new invoice is still a draft, advance through its scheduled finalization time. Check for a second paid invoice with a different ID on the same subscription.

Compare Stripe’s delivery attempts with the two invoices in your database. If only one credit exists, check whether your [deduplication key](/docs/guides/duplicates) blocks every later invoice on the subscription.
