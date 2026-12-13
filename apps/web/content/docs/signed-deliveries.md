---
title: Signed deliveries
description: Deliveries are signed with their destination's own secret, so your app can tell they came from Durablehooks. How to check it, and what each delivery carries.
---

Anyone who finds your app's webhook URL can post to it. So every delivery
Durablehooks sends carries a signature of its own, made with a secret that
belongs to its destination, and your app checks it before it trusts what
it was sent. The one exception is a sender that sends `webhook-*` headers
of its own that are not a whole Standard Webhooks set: those go as sent,
with none of ours (see [What a delivery carries](#what-a-delivery-carries)),
and your app refuses them as it refuses anything that does not verify.

## Our signature

Each delivery carries three headers in the Standard Webhooks format, an
open specification with libraries in most languages:

| Header              | Value                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `webhook-id`        | The delivery's id: the same for every attempt of it.                                                   |
| `webhook-timestamp` | When this attempt was sent, in Unix seconds.                                                           |
| `webhook-signature` | `v1,` and the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`, under the destination's signing secret. |

Each destination has its own signing secret, so one destination's secret
cannot sign for another. Any Standard Webhooks library checks the
signature, in any language.

## Checking it in your app

Keep the destination's signing secret in `DURABLEHOOKS_SIGNING_SECRET`
and check each delivery before you act on it. These are the snippets
**Verify in your code** shows on **Connections**, under the destinations
(choose **Show code**):

:::CodeGroup

```js [Node.js]
import { Webhook } from "standardwebhooks";

const webhook = new Webhook(process.env.DURABLEHOOKS_SIGNING_SECRET);

// The raw body, exactly as it arrived: not parsed and written again.
// Throws if the signature does not match or is too old.
const event = webhook.verify(rawBody, {
  "webhook-id": request.headers["webhook-id"],
  "webhook-timestamp": request.headers["webhook-timestamp"],
  "webhook-signature": request.headers["webhook-signature"],
});
```

```text [Python]
import os
from standardwebhooks.webhooks import Webhook

webhook = Webhook(os.environ["DURABLEHOOKS_SIGNING_SECRET"])

# The raw body, exactly as it arrived: not parsed and written again.
# Raises if the signature does not match or is too old.
event = webhook.verify(raw_body, {
    "webhook-id": request.headers["webhook-id"],
    "webhook-timestamp": request.headers["webhook-timestamp"],
    "webhook-signature": request.headers["webhook-signature"],
})
```

```text [Go]
import (
	"io"
	"net/http"
	"os"

	standardwebhooks "github.com/standard-webhooks/standard-webhooks/libraries/go"
)

func handle(w http.ResponseWriter, r *http.Request) {
	webhook, err := standardwebhooks.NewWebhook(os.Getenv("DURABLEHOOKS_SIGNING_SECRET"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	body, _ := io.ReadAll(r.Body)
	// Fails if the signature does not match or is too old.
	if err := webhook.Verify(body, r.Header); err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
}
```

```text [Ruby]
require 'standardwebhooks'

webhook = StandardWebhooks::Webhook.new(ENV.fetch('DURABLEHOOKS_SIGNING_SECRET'))

# The raw body, exactly as it arrived: not parsed and written again.
# Raises StandardWebhooks::WebhookVerificationError if it does not match.
event = webhook.verify(request.raw_post, {
  'webhook-id' => request.headers['webhook-id'],
  'webhook-timestamp' => request.headers['webhook-timestamp'],
  'webhook-signature' => request.headers['webhook-signature'],
})
```

```js [No library]
import { createHmac, timingSafeEqual } from "node:crypto";

// The secret is whsec_ and then the key, in base64.
const key = Buffer.from(
  process.env.DURABLEHOOKS_SIGNING_SECRET.slice("whsec_".length),
  "base64",
);

export const verify = (rawBody, headers) => {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  // Five minutes either way, as the libraries allow.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  // The body's bytes as they arrived, never turned into text first.
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.`)
    .update(rawBody)
    .digest("base64");
  // Several signatures while a secret is rolled: any one will do.
  return headers["webhook-signature"].split(" ").some((entry) => {
    const [version, signature] = entry.split(",");
    return (
      version === "v1" &&
      signature.length === expected.length &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    );
  });
};
```

:::

The libraries are `npm install standardwebhooks`,
`pip install standardwebhooks`,
`go get github.com/standard-webhooks/standard-webhooks/libraries/go` and
`gem install standardwebhooks`.

:::Callout{tone="warning" title="Check the raw body"}
The signature covers the body exactly as it was sent. Read it before your
framework parses it: JSON parsed and written out again is not the same
bytes, and fails the check.
:::

## Where the secret is

Open **Connections**. Each destination under **Destinations** has a
**Signing secret**, by its last four characters: ours, not a
provider's. **Reveal** shows it, with a button to copy it, until
you choose **Done**. It is made the first time it is needed, and it can
always be read again. It belongs to the destination's name, so a
destination taken out of routing and put back keeps it.

`dh secrets reveal --destination app` prints it alone, for a script.
`dh listen` names that command for each destination it sends to, and
prints the secret itself only with `--show-secrets`. CLI 0.0.3 to 0.0.5
print it by default: add `--json` there to hide it, and roll a secret
that was shared.

## Rolling it

**Roll** beside **Reveal** makes a new signing secret. It asks first how
long to keep the old one, under **Keep old secret**: **Don't keep**,
**1 hour**, **1 day**, or **7 days**, the most. While both are kept,
every delivery we sign carries a signature for each, two `v1,` entries in
`webhook-signature`, and any Standard Webhooks library accepts either. So
put the new secret in your app at any time before the old one ends.

At most three signing secrets are in force at once for a destination.
Rolling with **Don't keep** leaves the new one alone: every older secret stops
signing at once, one an earlier roll kept included, so a secret that
leaked is gone however long it was meant to be kept.

## Telling a repeat

`webhook-id` is the delivery's id, one per webhook and destination for
good: a retry and a replay carry the same one, with a new timestamp and
signature. Your app may receive the same delivery more than once (see
[Deliveries](/docs/deliveries#what-your-app-receives)), so use
`webhook-id` to recognise one it has already handled.

## The provider's own check keeps working

Your app may already check the provider's signature, with
`stripe.webhooks.constructEvent` say. A late retry or a replay used to
fail that check: Stripe's signature carries the time it was made, and
Stripe's libraries refuse one more than five minutes old.

For a source Durablehooks [verifies](/docs/verifying-signatures) whose
provider signs a time (Stripe, Standard Webhooks, Svix, or an HMAC of your
own with a `timestamp`), the provider's signature is made again at every
attempt, with the source's own secret, the one your app already has. So
`constructEvent` passes on the first attempt, on a retry hours later, and
on a replay next week. A provider whose signature carries no time
(GitHub, Shopify, GitLab) is forwarded exactly as it was sent: it does
not go stale.

A provider's signature is made again only for a webhook that was
verified, while its source still verifies the same way and has a secret.
Anything else is forwarded as it was sent.

## What a delivery carries

Every delivery also carries `x-durablehooks-verified`: `true` for a
webhook that was verified, `false` for one that failed and was delivered
under report mode, and no header for one that was not checked. Trust it
only once our signature has passed: a sender's own `x-durablehooks-*`
headers are dropped, so it can only come from us.

| The webhook                                | The provider's signature                                     | `webhook-*`                                                                                 | `x-durablehooks-verified` |
| ------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------- |
| Verified, and its provider signs a time    | Made again at each attempt, with every secret the source has | Ours                                                                                        | `true`                    |
| Verified, and its provider signs no time   | As it was sent                                               | Ours                                                                                        | `true`                    |
| Failed, under report mode                  | As it was sent                                               | Ours                                                                                        | `false`                   |
| Not checked                                | As it was sent                                               | Ours                                                                                        | none                      |
| Verified as `standard-webhooks`            | The same headers                                             | The sender's `webhook-id`, a new time, the sender's signature made again and ours beside it | `true`                    |
| Not checked, sent with its own `webhook-*` | The same headers                                             | The sender's `webhook-id` and `webhook-timestamp`, its signature and ours beside it         | none                      |
| Sent with `webhook-*` that are not a set   | The same headers                                             | The sender's, exactly as sent, and none of ours                                             | as above                  |

The fifth and sixth rows are a sender that signs with Standard Webhooks
itself: its id is kept, and ours goes beside its signature in the one
header, so both checks pass. In the sixth row the timestamp is the
sender's, and a library that refuses an old timestamp refuses a late
attempt: verify such a source as `"standard-webhooks"` and the time is
made new at every attempt.

Durablehooks never replaces or removes a header the sender sent, except
to make fresh a signature it verified. Some providers send a header of
their own named `webhook-signature` (an HMAC alone, in hex), or use
`webhook-id` for an id of theirs. A webhook that carries only some of the
three, or any of them not as Standard Webhooks writes it, keeps every one
exactly as it was sent, and its deliveries carry no signature of ours: a
check of the provider's signature keeps working, and a check of ours
refuses them. To have ours on such a source's deliveries, the sender has
to stop using those names.

A [test event](/docs/verifying-signatures#sending-a-test-event) is the one
delivery that also carries `x-durablehooks-test: true`, on every attempt;
no other delivery carries it, and a sender cannot send it. Its body was
chosen by whoever sent it, and its provider signature is made with the
source's real secret, so a handler that must never act on one refuses it
or treats it apart by this header.

Every delivery also carries `x-durablehooks-request-id`,
`x-durablehooks-delivery-id` and `x-durablehooks-attempt` (see
[Deliveries](/docs/deliveries#what-your-app-receives)), and the body as
it arrived, byte for byte.

## Signing cannot be turned off

Every delivery is signed, whatever its destination, but for the sender's
own `webhook-*` above. An app that does not check the headers ignores
them.

## From the terminal

```bash
dh secrets reveal --destination app               # the signing secret, alone
dh secrets roll --destination app --keep 24h      # a new one; the old accepted for a day
dh listen --show-secrets                          # also prints each destination's signing secret
```

See [the CLI reference](/docs/cli#secrets).
