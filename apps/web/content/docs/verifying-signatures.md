---
title: Verifying signatures
description: Check that each webhook really came from its provider, hold back what fails, and put right a wrong secret.
---

Stripe, GitHub, Shopify and most other providers sign each webhook with a
secret only you and they know. Turn verification on for a source and
Durablehooks checks that signature on every webhook from it, before
anything is delivered, so your app is sent only what the provider really
sent.

## What verification does

A source that verifies checks each webhook against its secret when it
arrives:

- **Verified**: the signature matches. The webhook is delivered as usual,
  marked as verified.
- **Held**: it does not. The webhook is stored, with why it failed, and
  not delivered. The provider is answered `401`, so it knows the webhook
  was refused.

A held webhook is kept like any other: you can read it, see why it failed,
and once its source's secret is right, [check it again](#checking-again)
to deliver it.

Your app may also check a signature on each delivery. For a verified
Stripe webhook, Durablehooks makes `Stripe-Signature` fresh at each
attempt, so the Stripe SDK's check passes with the Stripe endpoint's
signing secret. Only the [Durablehooks signature](/docs/signed-deliveries),
checked with the destination signing secret, shows that a delivery came
from Durablehooks. Use either check, or both.

## Turning it on for a source

When you connect a new source, pick the provider in **Get started** or
a signing method under **Connections** → **New connection** → **Other provider**.
For Stripe, [connect from the CLI](/docs/cli#connect-your-provider) with `dh connect stripe --url https://example.com/webhooks`.
Until you [set the secret](#setting-the-secret), the source holds incoming events.

**Enforced** in Connections or Overview describes a rule. **Verified**
on the request means the signature passed. A **Test** event checks your
handler. Send an event from the provider to verify the full setup.

To change an existing check or define your own, use a [routing file](/docs/routing#setting-routing).
Include the rest of your routing when applying a file. This example starts
with an empty environment.

```ts [durablehooks.config.ts]
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  sources: {
    stripe: { verify: "stripe" },
  },
  destinations: {
    app: { url: "https://example.com/webhooks/stripe" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

```bash
dh apply
```

`dh apply` warns of a source that verifies and has no secret yet: until
it has one, every webhook from it is held. [Set the secret](#setting-the-secret)
next, or set it first with `dh secrets set stripe`, which takes a secret
for a source routing does not verify yet.

## Providers

| Provider          | `verify`              | What is checked                                                                 | Its secret, and where the provider shows it                                                                                                                                        |
| ----------------- | --------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe            | `"stripe"`            | `stripe-signature`, signed within 5 minutes                                     | **Signing secret**, `whsec_...`: Developers, Webhooks, your endpoint, Signing secret                                                                                               |
| Polar             | `"polar"`             | Standard Webhooks signature and timestamp within 5 minutes                      | **Signing secret** from the endpoint under Settings → Webhooks. Use a Standard Webhooks endpoint.                                                                                  |
| GitHub            | `"github"`            | `x-hub-signature-256`                                                           | **Secret**, the text you typed when you made the webhook: the repository's or organization's Settings, Webhooks, your webhook, Secret                                              |
| Shopify           | `"shopify"`           | `x-shopify-hmac-sha256`                                                         | **Client secret**: for an app, its Client credentials in the Dev Dashboard; for a webhook made in the store's admin, Settings, Notifications, Webhooks, under the list of webhooks |
| Standard Webhooks | `"standard-webhooks"` | `webhook-id`, `webhook-timestamp`, `webhook-signature`, signed within 5 minutes | **Signing secret**, `whsec_...`: where the sender shows the endpoint's signing secret                                                                                              |
| Svix              | `"svix"`              | `svix-id`, `svix-timestamp`, `svix-signature`, signed within 5 minutes          | **Signing secret**, `whsec_...`: the endpoint's page in the sender's webhooks portal (Clerk: Webhooks, your endpoint; Resend: Webhooks, your webhook), Signing secret              |
| GitLab            | `"gitlab"`            | `x-gitlab-token`, a token rather than a signature                               | **Secret token**, the text you typed when you made the webhook: the project's or group's Settings, Webhooks, your webhook, Secret token                                            |

Clerk and Resend send their webhooks through Svix: verify them as
`"svix"`. A sender that signs with the Standard Webhooks format under its
own `webhook-*` headers is `"standard-webhooks"`.

## A sender of your own

A sender no provider above covers is written out as one of three
patterns, with `as` naming it.

### An HMAC signature

Most senders sign with an HMAC: a hash of the body, and often a time and
an id, under the shared secret. Say where the signature is and what it
covers:

| Setting     | What it says                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `algorithm` | `"sha1"`, `"sha256"` or `"sha512"`.                                                                                                                                                                                                   |
| `encoding`  | How the signature is written: `"hex"` or `"base64"`.                                                                                                                                                                                  |
| `signature` | Where it is: `header`; `prefix`, text before it such as `"sha256="`; `field`, when the header is a `k=v,k=v` list such as `"v1"`; `several: true` when it may carry more than one (a repeated field, or entries separated by spaces). |
| `timestamp` | Where the time it was signed is, if it is signed: `header`, `field`, and `toleranceSeconds`, how far from its arrival it may be. Unix seconds.                                                                                        |
| `id`        | Where a message id is, if it is signed: `header` and `field`.                                                                                                                                                                         |
| `signed`    | What is signed, in order: `"timestamp"`, `"id"`, `"body"`, and text between them as `{ literal: "." }`.                                                                                                                               |
| `key`       | How the secret is used: `"text"`, as it is (the default), or `"base64"`, the bytes after an optional `whsec_`.                                                                                                                        |
| `mode`      | `"enforce"` (the default) or `"report"`: see [below](#enforce-and-report).                                                                                                                                                            |

Header names are written in lower case. What is signed must include the
body, and a timestamp or an id is read exactly when it is signed. Calendly,
for instance, documents a `Calendly-Webhook-Signature` header of the form
`t=<seconds>,v1=<hex>`, an HMAC-SHA256 of the time, a dot and the body:

```ts [durablehooks.config.ts]
sources: {
  calendly: {
    verify: {
      as: "hmac",
      algorithm: "sha256",
      encoding: "hex",
      signature: { header: "calendly-webhook-signature", field: "v1" },
      timestamp: {
        header: "calendly-webhook-signature",
        field: "t",
        toleranceSeconds: 180,
      },
      signed: ["timestamp", { literal: "." }, "body"],
    },
  },
},
```

### A shared token

A sender that puts the secret itself in a header, as GitLab does:

```ts
verify: { as: "token", header: "x-webhook-token" }
```

### Basic authentication

A sender that sends `Authorization: Basic ...`, as one given an address
such as `https://user:password@<ingest address>/<source>` does. The
secret is `user:password`:

```ts [durablehooks.config.ts]
sources: {
  intranet: {
    verify: { as: "basic" },
  },
},
```

A token or basic authentication proves only that the sender holds the
secret: nothing covers the body, and the header is forwarded to your app
with the rest.

## Setting the secret

Open **Connections**, then the source under **Sources**, to reach its
screen. What comes first depends on where setup stands.

Until the source has a secret, **Connect Stripe** comes first, with what
each step needs under it:

1. **Add this address at Stripe**: the address, with a button to copy
   it, and where it goes at the provider (for Stripe, **In Stripe:
   Developers, Webhooks, Add destination**). Done once a webhook from
   Stripe has reached it.
2. **Set the signing secret**: paste the secret, named as the provider
   names it, under where the provider shows it, and choose **Set
   secret**. It is checked first: a secret the provider's scheme cannot
   use is refused, such as a Standard Webhooks secret that is not base64
   after `whsec_`.

Once it has a secret, and until a webhook from Stripe verifies with it,
**Waiting for Stripe** comes first. Only a webhook that verified with the
secret in force counts: after you roll the secret, one that verified
before is shown as history (**Verified with ending 9f2c, before this
secret was set**), and the screen waits again, even if the new secret
ends in the same four characters. A provider you connected with **Sign
in with Polar** lands here, with its endpoint already registered. If
nothing arrives, open **Check the endpoint at Stripe**: one endpoint
there sends to the source's address, its signing secret ends with the
last four shown, and Stripe has sent an event since. If an earlier
webhook arrived before the secret was set, it is linked here, and any it
held are listed under it with **Check N again**.

If the newest webhook from Stripe fails with the secret you set,
**Failing verification** comes first instead (**Stopped verifying** if
one passed with it before), with why, and **Roll secret** when a
different secret would fix it. If you rolled the secret and kept the old
one, and Stripe still signs with the old one, **Signed with the previous
secret** says until when it is accepted.

A test event never makes a source **Failing** or **Held**, even one sent
with a fault: its failures stay listed, marked **Test**, at the foot.

A test event never counts: Durablehooks signs it with the secret you
set, so it passes whatever Stripe was given. **Last from Stripe** is the
newest webhook Stripe sent, never a test event, with its verdict; it
opens that request's timeline. Once it is verified, it also shows your
app's response for each connected destination, and **Replay delivery**
for one that failed. A response sent before you changed a destination's
URL says **sent to a previous URL**.

Once a secret is set, its card is beside the facts: which secret and
when, with **Manage secret** to roll or remove it.

A provider's secret is never shown again, here or anywhere: the screen
shows only its last four characters and when it was set (**Ending 9f2c ·
set 2m ago**), and on hover the exact time and whether a member or an API
key set it. It is kept encrypted, in the environment's own storage.
**Remove** deletes it, and every webhook from the source is held until
one is set again.

## Enforce and report

A source verifies in one of two modes:

- **`enforce`**, the default: a webhook that fails is held.
- **`report`**: a webhook that fails is recorded as failed and delivered
  anyway, with `x-durablehooks-verified: false`.

```ts
stripe: { verify: { as: "stripe", mode: "report" } },
```

To turn verification on for a source that is already receiving live
webhooks without holding any back by mistake:

:::Steps

### Report first

Apply the source with `mode: "report"`, and set its secret.

### Watch what fails

**Connections** shows what each source received over the last day, and
its own screen how many of those failed (**Last day**, such as `9
received · 3 failed verification`). On
**Webhooks**, **Verification**: **Failed** lists what failed, each marked
**Failed, delivered**.

### Enforce

Once nothing fails that should not, take `mode` out (or write
`"enforce"`) and apply again. The source's screen shows the line to use.

:::

## Reading why one failed

**Webhooks** says which webhooks failed their check: a held one says
**Held** where its deliveries would be, and one delivered under report
mode is marked **Failed, delivered**. **Verification** narrows the list
to **Verified**, **Failed** or **Not checked**.

On a request, beside the list or on its own page, choose **Verify** on
its timeline (a webhook that failed opens on it): the verdict's mark, the
provider it was checked as under **Checked as** (Stripe's mark, and
**Preset** with what it reads: the header, and how long after signing a
webhook may arrive), its **Mode** (**Enforce**, or **Report mode**), the
**Secret** that matched, by its last four, and the check step by step, a
line each, under **Checked on arrival** and each **Checked again** since
(the header found and read, when it was signed against when it arrived,
which secret matched). For one that failed, its **Reason**, with what to
do behind the ⓘ beside it:

| Reason                       | What it says                                                         | What to do                                                                                                                                                            |
| ---------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No secret                    | No signing secret was configured for this check.                     | Set the source's secret.                                                                                                                                              |
| A missing header             | No stripe-signature header. Is this sender Stripe?                   | Make sure the provider is what sends to this address, and that it signs what it sends (GitHub and GitLab sign only once the webhook has a secret).                    |
| A header that cannot be read | The stripe-signature header could not be read as Stripe writes it: … | The sender does not sign as that provider does: check the source's `verify` names the right one.                                                                      |
| Signed too long ago          | Signed 10 minutes before it arrived; 5 minutes allowed.              | A webhook sent again from a saved copy carries its old time and cannot pass: have the provider send it again. A time in the future means the sender's clock is ahead. |
| No match                     | No signature matched the secret ending 9f2c.                         | Set the secret again, with the one this sender signs with.                                                                                                            |

Where a provider has a known trap, the ⓘ adds it: for Stripe, that
each endpoint has its own secret, test mode and live mode differ, and
`stripe listen` signs with a secret of its own. It never shows the
signature that was expected.

When a secret is what puts it right (no secret, or no match), the card
has **Test a secret**: paste a secret and press **Test secret**, and it
is checked in your browser against this webhook's body and headers, as
the service would check it, and is not sent anywhere. The card says
**This secret verifies this request.** or why it does not, with **Each
step** under it.
Once one passes, on a held webhook, **Set as stripe's secret and check
again** sets it as the source's secret and checks the webhook again, so
it is delivered.

**CLI**, under it, has the same from a terminal: `dh requests verify` to
check it again, and `dh verify` with the webhook's own headers to try a
secret on your machine, with the body saved as `body.json` (see
[the CLI](/docs/cli#verifying-signatures)).

## Checking again

A held webhook is never replayed: a replay would deliver it round the
check. Once the source's secret is right, it is checked again instead,
with the secrets the source has now and its time read against when it
first arrived. One that passes is delivered to where routing sends its
source now.

- **One webhook:** **Check again** on its page, or **Set as stripe's
  secret and check again** once a secret you tested there passes. The
  secret it replaces is still accepted for a day, as when you roll one.
- **Everything a source holds:** **Check N again** on the source's
  screen, under **Held**. Nothing is sent until you confirm: it first
  shows how many it will check, whether test events are included (off
  unless you tick them), and the destinations each that passes is sent
  to now. **Cancel** is focused, and Escape cancels. Once you confirm it
  goes through them a batch at a time and says what came of them in one
  line, such as `Checked 50 again: 50 verified and queued`. If where
  they go changes before it runs, it sends nothing more and asks you to
  review them again.

Queued means the deliveries are made; each destination's response shows
on the request once it answers. A source that no longer verifies, or
now only reports, has nothing to hold a webhook for: checking it again
releases it and queues its deliveries. One that
fails again stays held, with the reason it fails for now.

:::Callout{tone="warning" title="A provider may send it again too"}
A held webhook was answered `401`, so its provider may also send the same
event again by itself, and that copy is received as a new webhook.
Durablehooks does not remove repeats: if you check the held one again and
the provider has sent it again, your app receives both. Tell them apart
by the provider's own event id, such as Stripe's `evt_...`.
:::

## Rolling a provider's secret

When a provider gives you a new secret but goes on signing with the old
one for a while, set the new one and keep accepting the old. Once a
source has a secret, **Manage secret** on its card offers **New signing
secret** and **Keep old secret**: **Don't keep**, **1 hour**, **1 day**, or **7 days**, the
most. Choose **Roll secret**. Meanwhile a webhook signed with either
passes, and the card says until when the old one is accepted.

At most three secrets are accepted at once for a source, the current one
and two before it. A secret set with **Don't keep** (or `dh secrets set` without
`--keep`) is the only one accepted from then on: every older one stops,
one an earlier roll kept included, so a secret that leaked is gone at
once.

## The tolerance

Stripe, Standard Webhooks and Svix sign the time with each webhook, and a
webhook signed more than 5 minutes before (or after) it arrived fails, as
the providers' own libraries would refuse it: an old copy of a signed
request cannot be sent again. The time is always read against when the
webhook arrived, so checking it again a day later reads it the same way.

To allow more or less, give `toleranceSeconds`, a whole number of
seconds:

```ts
stripe: { verify: { as: "stripe", toleranceSeconds: 600 } },
```

GitHub, Shopify and GitLab sign no time, so they take none. A sender of
your own sets it in `timestamp`.

## Sending a test event

**Send test event** on a source's screen opens a form that sends a
webhook Durablehooks signs with the source's own secret, as its provider
would, so you can see the whole path work with nothing set up at the
provider. It is offered once the source has a secret to sign with, and it
is marked **Test** wherever it is shown.

Under **Payload**, choose **Built-in event** or **Custom body**. For
Stripe, GitHub, Polar and Shopify, a built-in event is one of theirs,
chosen under **Event** and built with fresh identifiers, as that
provider shapes it; any other source is sent a small **Sample**. A custom
body is sent as you typed it, as JSON, without the provider's other
headers. Only the payload you chose is sent: a body you typed stays in
its field while you choose an event, but is never sent with it, and an
empty custom body is refused rather than replaced.

Above **Send test event**, the form says what sending does before you
send: **Delivers to** with your destinations by name, **Not routed**
when routing sends the source nowhere, or **Held** for a fault sure to
fail on a source that enforces. **Tampered** on a token or basic
authentication source is said to deliver, since that check does not sign
the body. Its deliveries are real: your app receives a
test event as it would a webhook.

**Fault** sends one that fails its check on purpose, to see what that
looks like and what your alerting does with it. Each choice says what it
does on hover:

| Choice           | What is sent                                                                          |
| ---------------- | ------------------------------------------------------------------------------------- |
| **None**         | Signed as the provider signs, with the source's secret.                               |
| **Tampered**     | Its body is changed after it is signed. A token or basic authentication still passes. |
| **Stale**        | Signed twice the tolerance before it is sent. Only where the provider signs a time.   |
| **Unsigned**     | Sent with no signature at all.                                                        |
| **Wrong secret** | Signed with a random secret, not the source's.                                        |

The result says it was sent and to how many deliveries (**Test event sent ·
1 delivery**), marks its verdict (**Verified**, **Held**), shows the check
step by step, and leads to the request. A test event is an ordinary webhook in every other way: it is
listed under **Webhooks**, marked **Test**, and delivered to your app like
any other. A source that does not verify is sent the sample unsigned.

Every delivery of a test event carries `x-durablehooks-test: true`, and no
other delivery does. Its provider signature is real, made with the
source's own secret, and anyone who may send test events chose its body,
so a handler in production that must not act on one (a payment, an email)
refuses it or branches on that header. Trust the header once our
signature has passed: a sender's own `x-durablehooks-*` headers are
dropped (see [Signed deliveries](/docs/signed-deliveries#what-a-delivery-carries)).

## From the terminal

```bash
dh secrets set stripe                     # asked for without echo; or - for standard input, or --from-env NAME
dh secrets roll stripe --keep 24h         # a new secret, the old accepted for a day
dh secrets list                           # every secret, by its last four
dh secrets remove stripe

dh trigger stripe                         # Stripe's test events
dh trigger stripe payment_intent.succeeded
dh trigger stripe invoice.paid --fault stale

dh requests list --verification failed    # or verified, or none
dh requests list --origin sender --verification verified   # from the sender, signature passed
dh requests verify req_01...              # check one held webhook again
dh requests verify --failed --source stripe

dh verify --as stripe --secret-env STRIPE_WEBHOOK_SECRET \
  -H "stripe-signature: t=...,v1=..." -d @event.json --at 2026-12-01T12:00:00Z
```

`--origin sender` leaves out test events but not failed signatures, so
pair it with `--verification`. If `dh requests list --help` doesn't list
`--origin`, upgrade the CLI.

A secret is never given as an argument, so it never lands in your shell's
history. `dh verify` needs no account: it runs the service's own check on
your machine and prints each step. See
[the CLI reference](/docs/cli#verifying-signatures).
