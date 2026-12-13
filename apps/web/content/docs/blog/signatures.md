---
title: One body, two webhook signatures
description: Run a one-byte experiment to see how parsing JSON before verification breaks a valid webhook.
---

Consider these two request bodies.

```json
{ "paid": true }
```

```json
{ "paid": true }
```

Both tell the app that an invoice was paid. The second has an extra space after the colon. For a signature check, that's a different message.

## Try it in the browser

1. Open the [webhook signature verifier](/tools/webhook-signature-verifier) and select GitHub.
2. Enter the first body and a made-up test secret. Generate the signature and check it.
3. Insert the space without generating another signature. Check again.
4. Remove the space. The original signature works again.

Now switch to Shopify and generate the signature again. The digest for the same key and bytes is represented differently. GitHub puts a hex digest after `sha256=`. Shopify uses Base64.

## Where the original bytes disappear

A common Express setup runs a JSON parser for every route. A webhook handler then stringifies the parsed object to check the signature. It may pass local tests because the fixture came from the same serializer. The first sender that includes an extra space exposes the mistake.

Keep the raw bytes for the webhook route. Check them first and parse them once you trust the sender. In a regression test, sign the version with the space and send it unchanged. Then remove the space and expect rejection.

## What we test in our guides

We run the verification functions in the [GitHub](/docs/guides/github), [Shopify](/docs/guides/shopify) and [Stripe](/docs/guides/stripe) guides against signed examples. We change the body and swap the secret. The functions have to reject both. That catches a subtle documentation bug where the example works for valid requests but would accept an invalid one too.
