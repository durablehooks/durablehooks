---
title: How do I replay a failed Shopify webhook?
description: Find a missed order, retry just the failed Shopify delivery and check that the warehouse created one shipment.
---

Start with the shop and order ID. Look for an existing shipment before you retry. A warehouse timeout can mean the shipment was booked and the response was lost.

## Did Durablehooks receive the order?

Open **Receive → Incoming events** in the environment connected to the shop. Find the `orders/create` request around the order time and check its details.

- **No request in history.** Check [Shopify’s delivery logs](https://shopify.dev/docs/apps/build/webhooks/troubleshoot) for the address and response. If there’s no retained request to replay, [reconcile against Shopify](https://shopify.dev/docs/apps/build/webhooks) by fetching the current order and processing any missing work. A generated sample cannot recover the original order.
- **Held for verification.** Check the [Shopify signing key](/docs/guides/shopify) and [check again](/docs/verifying-signatures#checking-again). There may be no delivery yet.
- **Accepted.** A 200 at Shopify tells you about receipt. Check [the next HTTP request](/blog/replay) to see what the warehouse returned.

## How do I retry shipping without resending the receipt?

In a test environment, have the warehouse route return 503 before it writes anything. Send a test order from a development store. Let the receipt route succeed. Then restore the warehouse route.

1. Open **Deliveries**, filter by **Destination** and select the warehouse attempt for that order. Check the timeline for a scheduled retry or a later success.
2. If shipping is still missing and the handler [deduplicates by shop, order and operation](/docs/guides/duplicates), choose **Replay delivery**. This runs a pending retry now. **Replay request** would also send to the receipt route.
3. Check for a 2xx on the new attempt, one shipment in the warehouse and no additional receipt attempt. If the response is another 503, inspect the response details before [retrying again](/docs/deliveries#replay).
