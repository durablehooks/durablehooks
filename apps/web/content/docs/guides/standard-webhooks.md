---
title: Debug a Standard Webhooks signature
description: Check the message ID, timestamp, original bytes and signing secret when verification fails.
---

A Standard Webhooks signature covers three things in order. For ID `msg_42`, timestamp `1735689600` and body `{"paid":true}`, the exact input is

```text
msg_42.1735689600.{"paid":true}
```

The dots matter. The timestamp here is historical, so a live verifier should reject this example.

## Check one failed request

1. Read `webhook-id`, `webhook-timestamp` and `webhook-signature` from the same attempt. A retry may have a new timestamp.
2. Check the clock. Durablehooks allows five minutes either side of the signing time, in seconds.
3. Pass the original body to the [verification library](/docs/signed-deliveries). Re-encoding JSON can change spacing and key order.
4. Check which hop you’re verifying. The provider signs its request to Durablehooks. Your destination has its own secret for deliveries from Durablehooks.

For HMAC keys, the bytes after decoding the Base64 part of `whsec_…` are the key. A library that expects the full secret handles this for you. During rotation the header can contain multiple space-separated signatures. One matching v1 signature is enough.

## Prove the fix

Send a fresh event, then repeat it with one changed byte and the old signature. Only the original should pass. [Try this with Polar](/docs/guides/polar).
