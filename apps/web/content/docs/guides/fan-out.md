---
title: Forward one webhook to multiple endpoints
description: Deliver an order to fulfilment and analytics, then recover one endpoint without repeating the other.
---

Suppose a store sends one paid order. Fulfilment should ship it once, even when analytics is down.

## Wire the two destinations

1. [Connect Shopify](/docs/quickstart) to a test fulfilment endpoint. Confirm a signed order reaches it.
2. Open **Sources** and [add a destination](/docs/routing#adding-a-destination) for analytics on the same source. Use a separate test URL.
3. Have analytics return 503 and fulfilment return 204. Send one new test order.

Open **Receive → Incoming events**. You should see one webhook. Switch to **Deliveries** and find the two results.

## Recover analytics

Restore analytics while its delivery is pending and let the next retry run. If retries are exhausted, open only the failed delivery and choose **Replay delivery**. Check the destination URL and whether the app already committed the event before confirming.

Count one shipment and one analytics record. Sending the order again from the store would reach both destinations. [Guard against duplicates](/docs/guides/duplicates) in each app.
