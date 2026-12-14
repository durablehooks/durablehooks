---
title: Stripe webhook signature verification
description: Fix No signatures found matching the expected signature for payload, and verify Stripe webhooks in Express, Next.js, Workers or by hand.
---

Seeing `No signatures found matching the expected signature for payload`? Check the original body and the endpoint’s `whsec_...` secret first.

- [Express](#express) — use `express.raw({ type: "application/json" })` before parsing JSON.
- [Next.js](#nextjs-app-router) — read `await req.text()` once.
- [Testing locally](#testing-on-your-machine) — use the key printed by the listener.

```text [Agent prompt]
Find the Stripe webhook route. Check middleware order, the raw body and which environment variable provides the endpoint signing secret. With synthetic local test data, prove the original body passes and changing one byte fails. Never print secrets or call a live Stripe account.
```

Try the [signature verifier](/tools/signature-verifier) with a signed Stripe example. Choose **Expired timestamp** to see a matching signature fail the timestamp check.

## Why does my Stripe webhook work locally but fail in production?

Open the live destination in [Stripe Workbench](https://docs.stripe.com/webhooks) and find the delivery for the event ID. Start with the first difference from localhost.

| What you see      | What to check                                                                                                                                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No attempt        | Confirm the event happened in the live account and the destination subscribes to that event type. A sandbox subscription won’t exercise this URL.                                                                                         |
| 301 or 302        | Register the final HTTPS path directly. Check redirects for login, host names and trailing slashes.                                                                                                                                       |
| 400 or 401        | Check which layer rejected the POST. If the handler reports a signature mismatch, replace the local listener key with the live destination’s signing secret in the deployed environment. Check that middleware passes the original bytes. |
| 2xx but no update | Follow the event ID to the queue or [downstream delivery](/blog/replay). Check whether the app committed the change before resending.                                                                                                     |

Reproduce the middleware check in staging using a [sandbox subscription](/docs/guides/stripe-subscriptions) and its own endpoint secret. Compare the route, status and verification result without logging secrets or request bodies.

## How Stripe signs a webhook

Every webhook Stripe sends carries one header:

```text
Stripe-Signature: t=1735689600,v1=0e0bcd8c85392d861ea341f1672b09b4449d99f24c814a4aa784b82598487c2f
```

- `t` is when Stripe signed this attempt, in Unix seconds.
- `v1` is the HMAC-SHA256, in hex, of `t`, a `.` and the raw body:
  `1735689600.{"id":"evt_...`. The key is the endpoint's signing secret
  as text, `whsec_` included.
- While a secret is being rolled, the header carries a `v1` for each
  secret: one matching is enough.
- `v0` (sent with sandbox events) is not a signature to check, and
  `secret`, `destination` and `payload` are unsigned entries Stripe may add
  to help you debug. Read `t` and every `v1`, and pass over the rest.

Stripe signs each attempt when it sends it, a retry included, and its
libraries refuse a signature more than 5 minutes old. Thin events carry
the same header; Stripe's library checks them in `parseEventNotification`
rather than `constructEvent`.

## Why the check fails

### The body was parsed before the check

The signature covers the body byte for byte. JSON parsed and written out
again has other whitespace, and sometimes other escapes, so it no longer
matches:

- **Express**: `app.use(express.json())` above the webhook's route parses
  the body first. Stripe's library then says
  `Webhook payload must be provided as a string or a Buffer`, or, when
  the object was turned back into a string, `No signatures found`. Put
  `express.raw({ type: "application/json" })` on the webhook's route,
  and register `express.json()` after it.
- **Next.js App Router**: `await req.json()`, then `JSON.stringify`, is
  not the body Stripe sent. Read `await req.text()` and pass that.
- **Next.js Pages Router**: turn off the route's `bodyParser`
  (`export const config = { api: { bodyParser: false } }`) and read the
  body yourself.
- **Anything in between**: a proxy, queue or logging middleware that
  forwards a re-serialized copy breaks it the same way.

### The secret is not this endpoint's

Each Stripe endpoint has its own secret, test mode and live mode differ,
and `stripe listen` signs with a secret of its own. In Stripe's Dashboard,
open the endpoint under **Webhooks** in Workbench and reveal its signing
secret; when testing with the Stripe CLI, use the one `stripe listen`
prints. Both start with `whsec_`. Check that the variable your app reads
holds exactly that, with no trailing newline or space. When the header
carries a `secret` entry, its last characters are those of the secret
Stripe signed with.

### The time is outside the tolerance

`Timestamp outside the tolerance zone` means the signature matched but
`t` is more than 5 minutes old. Stripe signs every attempt when it sends
it, so a webhook sent again from a saved copy carries its old time: have
Stripe send it again (**Resend** on the event) instead. A server whose
clock is off fails the same way: keep it in sync with NTP. Never pass a
`tolerance` of `0`: it turns the time check off.

## Verifying with Stripe's library

Keep the endpoint's secret in `STRIPE_WEBHOOK_SECRET`, and verify in one
place:

```js [lib/stripe-webhook.js]
import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// rawBody: the body exactly as it arrived, a string or a Buffer, never a
// parsed object. signature: the Stripe-Signature header.
// Throws when no v1 matches, or when it was signed over 5 minutes ago.
export function stripeEvent(rawBody, signature) {
  return stripe.webhooks.constructEventAsync(
    rawBody,
    signature,
    process.env.STRIPE_WEBHOOK_SECRET,
  );
}
```

The client wants your API key to be made, but checking a signature sends
nothing to Stripe. `constructEventAsync` works on every runtime. On Node,
`constructEvent` does the same synchronously; on Bun, Deno, Cloudflare
Workers and edge runtimes Stripe's library checks with Web Crypto, and
`constructEvent` throws
`SubtleCryptoProvider cannot be used in a synchronous context`.

### Express

```js [server.js]
import express from "express";
import { stripeEvent } from "./lib/stripe-webhook.js";

const app = express();

// This route's body raw, as a Buffer, before any JSON parser.
app.post(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    let event;
    try {
      event = await stripeEvent(req.body, req.headers["stripe-signature"]);
    } catch (err) {
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
    // Handle event.type, and answer quickly.
    res.json({ received: true });
  },
);

// Every other route's JSON, after the webhook's route.
app.use(express.json());

app.listen(3000);
```

### Next.js App Router

```ts [app/api/webhooks/stripe/route.ts]
import { stripeEvent } from "@/lib/stripe-webhook";

export async function POST(req: Request) {
  // The body as text, exactly as it arrived: never req.json().
  const body = await req.text();
  let event;
  try {
    event = await stripeEvent(body, req.headers.get("stripe-signature"));
  } catch (err) {
    return new Response(`Webhook Error: ${(err as Error).message}`, {
      status: 400,
    });
  }
  // Handle event.type, and answer quickly.
  return Response.json({ received: true });
}
```

## Verifying without a library

The same check by hand: the HMAC of `<t>.<raw body>`, compared with every
`v1` in constant time, and `t` within 5 minutes. Unlike Stripe's
libraries, these also refuse a `t` more than 5 minutes ahead of your
clock.

:::CodeGroup

```js [verify-stripe-signature.js]
import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the body exactly as it arrived, a Buffer or a string.
// header: the Stripe-Signature header. secret: the endpoint's whsec_... secret.
export function verifyStripeSignature(
  rawBody,
  header,
  secret,
  toleranceSeconds = 300,
) {
  // t=<seconds>,v1=<hex>: keep t and every v1, pass over the rest.
  const entries = String(header ?? "")
    .split(",")
    .map((entry) => {
      const at = entry.indexOf("=");
      return [entry.slice(0, at), entry.slice(at + 1)];
    });
  const timestamp = Number(entries.find(([name]) => name === "t")?.[1]);
  const signatures = entries
    .filter(([name]) => name === "v1")
    .map(([, value]) => value);
  if (!Number.isInteger(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSeconds) return false;

  // The secret is the key as text, whsec_ included.
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  const matched = signatures.some((signature) => {
    // Buffer.from stops at the first character that is not hex: check first.
    if (!/^(?:[0-9a-f]{2})+$/i.test(signature)) return false;
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });

  return matched;
}
```

```js [verify-stripe-signature.web.js]
// Web Crypto: Cloudflare Workers, Deno, Bun, Vercel's edge runtime.
const encoder = new TextEncoder();

// rawBody: the body as text, exactly as it arrived (await request.text()).
// header: the Stripe-Signature header. secret: the endpoint's whsec_... secret.
export async function verifyStripeSignature(
  rawBody,
  header,
  secret,
  toleranceSeconds = 300,
) {
  // t=<seconds>,v1=<hex>: keep t and every v1, pass over the rest.
  const entries = String(header ?? "")
    .split(",")
    .map((entry) => {
      const at = entry.indexOf("=");
      return [entry.slice(0, at), entry.slice(at + 1)];
    });
  const timestamp = Number(entries.find(([name]) => name === "t")?.[1]);
  const signatures = entries
    .filter(([name]) => name === "v1")
    .map(([, value]) => value);
  if (!Number.isInteger(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSeconds) return false;

  // The secret is the key as text, whsec_ included.
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  // One HMAC, however many v1 the header carries.
  const expected = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`${timestamp}.${rawBody}`),
    ),
  );
  return signatures.some((signature) => {
    if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
    // Compare every byte, whatever the first difference: no === of your own.
    let difference = 0;
    for (let i = 0; i < expected.length; i++) {
      difference |=
        expected[i] ^ parseInt(signature.slice(i * 2, i * 2 + 2), 16);
    }
    return difference === 0;
  });
}
```

:::

To try your own code, this request verifies with this secret when it
arrives at `2025-01-01T00:00:30Z`, 30 seconds after it was signed. Stripe
publishes no signed example, so it was computed with `node:crypto`:

```text
secret            whsec_test_secret_for_examples_only
stripe-signature  t=1735689600,v1=0e0bcd8c85392d861ea341f1672b09b4449d99f24c814a4aa784b82598487c2f
body              {"id":"evt_test_webhook","object":"event","type":"payment_intent.succeeded"}
```

## Testing on your machine

The Stripe CLI forwards your account's events to your app and signs them
with a secret of its own, which it prints when it starts and keeps between
runs:

```bash
stripe listen --forward-to http://localhost:3000/webhooks/stripe
```

It keeps running. In another terminal, send it an event:

```bash
stripe trigger payment_intent.succeeded
```

Use that secret while it forwards, and the endpoint's secret once Stripe
sends to your server.

## With Durablehooks

To test offline, [start a local Stripe handler](/docs/guides/localhost). Run `dh trigger stripe payment_intent.succeeded --dev` with the development key loaded. Repeat with `--fault tampered` and confirm the handler refuses it.

For real events, [connect Stripe](/docs/quickstart) and save the endpoint’s signing secret. A failed check returns 401 and holds the webhook. Fix the secret and [check again](/docs/verifying-signatures#checking-again) while the event is still in history.

Each delivery of a verified event gets a fresh `Stripe-Signature` so your SDK can verify retries. To check that the delivery came through Durablehooks, also [verify the destination signature](/docs/signed-deliveries).
