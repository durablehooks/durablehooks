---
title: How do I test webhook idempotency?
description: Test idempotency, survive a lost response and replay only the failed delivery.
---

An invoice was paid, your database committed the credit, then the connection closed. The sender saw no response. The next attempt must succeed without applying a second credit.

## Pick a stable key

For Stripe, verify the signature and read the event’s top-level `id` to recognize a redelivery. For [Standard Webhooks](/docs/guides/standard-webhooks), use the verified `webhook-id` header.

Two distinct Stripe events can describe the same invoice. For a credit, use the account, invoice ID (`data.object.id`) and operation (“grant credit”) as the unique key. A later invoice for the same customer must still work.

## Make the write atomic

1. Verify the request. Start a database transaction.
2. Insert the operation key under a unique constraint. If it already exists, return success without applying the credit again.
3. Write the credit and any pending notification in that same transaction. Commit before returning 2xx.

On failure, roll back the key too. Otherwise a retry could skip unfinished work. For an external service, send the same idempotency key from the notification worker if the service supports it.

## Will two copies produce one credit?

[Set up the local Stripe route](/docs/guides/localhost) with a disposable database.

```bash
dh trigger stripe invoice.paid --dev --repeat 2
```

Check for two successful responses and exactly one credit. Running the command again generates a new customer too, so it won’t catch a handler that only credits each customer once.

## Can the same customer renew?

Reset the test database. With `jq` installed, send three signed events for the same subscription. These minimal examples assume the handler only needs the fields shown. Add any other fields your app requires and stub external lookups.

```bash
send_invoice() {
  jq -n --arg event "$1" --arg invoice "$2" '{
    id: $event, object: "event", type: "invoice.paid",
    data: {object: {
      id: $invoice, object: "invoice", paid: true,
      customer: "cus_example", subscription: "sub_example"
    }}
  }' | dh trigger stripe invoice.paid --dev --data -
}

send_invoice evt_first in_jan
send_invoice evt_second in_jan
send_invoice evt_renewal in_feb
```

Expect one credit after the first call, still one after the second and two after the third. Three credits suggest you deduplicate only by event ID. One suggests the key is too broad, perhaps the customer or subscription ID.

## What if both requests arrive at once?

The repeat command exercises retries. For a race, have your app test harness start two requests for the same signed invoice and hold both just before the insert. Release them together. Wait for both transactions to finish, then read the ledger from a new connection.

| Fault to inject on a fresh invoice           | Before retry                         | After retry                  |
| -------------------------------------------- | ------------------------------------ | ---------------------------- |
| Two concurrent requests                      | Both finish successfully, one credit | Still one credit             |
| Throw after inserting the key, before commit | No key and no credit                 | One key and one credit       |
| Drop the response after commit               | One credit, sender sees a failure    | Success and still one credit |

Assert the notification count too. An extra email can escape even when the balance is right. [Run the repeat check in GitHub Actions](/docs/guides/ci) and keep the race and rollback cases in the database suite.

```text [Agent prompt]
Find the webhook handler and its database transaction. Add local regression tests for two concurrent copies, a rollback before commit and a lost response after commit. Assert one business action per invoice and two for different invoices. Use synthetic data, no production credentials or external sends. Show the test results.
```
