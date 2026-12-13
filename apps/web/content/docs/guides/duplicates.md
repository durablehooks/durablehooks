---
title: Handle duplicate webhooks safely
description: Test idempotency, survive a lost response and replay only the failed delivery.
---

An invoice was paid, your database committed the credit, then the connection closed. The sender saw no response. The next attempt must succeed without applying a second credit.

## Pick a stable key

For the same delivery, use the verified `webhook-id`. For separate notifications about the same payment, use the business operation, such as the account, invoice ID and “grant credit”. Two different invoices for the same customer must both work.

## Make the write atomic

1. Verify the request. Start a database transaction.
2. Insert the operation key under a unique constraint. If it already exists, return success without applying the credit again.
3. Write the credit and any pending notification in that same transaction. Commit before returning 2xx.

On failure, roll back the key too. Otherwise a retry could skip unfinished work. For an external service, send the same idempotency key from the notification worker if the service supports it.

## Test the failure

[Set up the local Stripe route](/docs/guides/localhost) with a disposable database.

```bash
dh trigger stripe invoice.paid --dev --repeat 2
```

Check for two successful responses and exactly one credit. Then simulate a failure before commit on a fresh invoice. Restore the database and [replay the failed delivery](/docs/deliveries#replay). Expect one credit for that invoice too.

```text [Agent prompt]
Find the webhook handler and its database transaction. Add local regression tests for two concurrent copies, a rollback before commit and a lost response after commit. Assert one business action per invoice and two for different invoices. Use synthetic data, no production credentials or external sends. Show the test results.
```
