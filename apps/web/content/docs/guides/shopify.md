---
title: Verify Shopify webhooks in Node.js
description: Check X-Shopify-Hmac-Sha256 against the raw request body and reproduce a failed signature on localhost.
---

Read the body as bytes before parsing JSON. For an app subscription, use the app’s client secret. For a webhook you created in the store admin, use the signing key shown under the webhook list.

## Check X-Shopify-Hmac-Sha256

Pass the original buffer, the value of `request.headers["x-shopify-hmac-sha256"]` and the secret to this function. Reject a failed check before doing any work.

```js [verify-shopify.js]
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(body, header, secret) {
  if (!secret || typeof header !== "string") return false;
  const mac = createHmac("sha256", secret).update(body).digest("base64");
  const expected = Buffer.from("" + mac);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
```

With Express, put `express.raw({ type: "application/json" })` on this route before the global JSON parser and send JSON from Shopify. With a Fetch request, use `Buffer.from(await request.arrayBuffer())`.

## Why the signature fails

A hex digest can look plausible and still fail every time. Shopify sends Base64, including the padding. A store access token or an OAuth query-string HMAC will give you a different result.

Try the [signature verifier](/tools/signature-verifier) with sample data. Generate a signature, add a space to the body and check again. Even if the JSON means the same thing, the signature changes.

## What if verification passed but the order is missing?

[Find and replay the failed Shopify delivery](/docs/guides/shopify-replay). For a Fetch handler, [test Shopify on Cloudflare Workers](/docs/guides/cloudflare-workers).

## Test locally

[Install the CLI](/docs/cli#install-the-cli). Run the first command, load the printed development key in your app and start the handler. Run the triggers in a second terminal in the same directory.

```bash
dh dev shopify --to localhost:3000/webhooks
dh trigger shopify orders/create --dev
dh trigger shopify orders/create --dev --fault tampered
```

Expect a 2xx, then a rejection. A valid signature alone cannot tell you whether you've processed this event. [Test duplicates](/docs/guides/duplicates) before connecting a real sender.
