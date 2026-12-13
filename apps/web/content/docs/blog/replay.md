---
title: The webhook returned 200. Why did the order never ship?
description: Follow a webhook through two HTTP requests and reproduce a failed delivery, recovery and duplicate locally.
---

The payment provider shows a green tick. The order is paid. The warehouse has never heard of it.

There are two HTTP requests in that story. The provider sent an event to a webhook service, which accepted it. The service then tried to send it to the warehouse. The green tick tells you about the first request.

## Reproduce the second request

Run this with Node.js 22.18 or later. It creates a temporary handler and uses a Polar subscription as the test order.

```bash
npx durablehooks@latest demo
```

Here’s what we saw when we ran it.

| Response | What the handler did      | Notifications sent so far |
| -------- | ------------------------- | ------------------------- |
| 503      | Unavailable               | 0                         |
| 204      | Processed the saved event | 1                         |
| 204      | Recognised a duplicate    | 1                         |
| 401      | Refused a changed body    | 1                         |

The interesting result is the second 204. You can’t tell from the response code whether the app did work. We counted notifications too.

## Why replay one delivery?

Imagine that the same order also went to the receipts service. It sent the receipt successfully. Resending the event from the provider could issue another receipt while you're trying to fix shipping.

In Durablehooks, open **Activity** and switch from **Received** to **Deliveries**. Look for the warehouse destination and its attempt history. Check the warehouse database before replaying. A timeout could mean the write succeeded and the response got lost.

## The test worth keeping

Force a failure just after your handler commits its work. Deliver the same event again. You want one shipment and a successful response. If you get two shipments, the next fix belongs in [the handler’s transaction](/docs/guides/duplicates).

If the event never reached the warehouse at all, start with [delivery status and retries](/docs/deliveries).
