---
title: Quickstart
description: Connect a provider and confirm that a signed event reaches your app.
---

## Try a webhook in your browser

Choose **Try Durablehooks** in [Get started](/start). Edit a Stripe, GitHub, Shopify or Polar example and send it. The first Billing attempt returns 503. Replay just that delivery, then replay again to check for duplicate access grants. **Connections** changes which example apps receive your tests. **Send** publishes an invoice to an example subscriber.

Copy your URL to receive a test POST. Open **Receive** and refresh to inspect the body, content type and time. **Test this JSON** copies a small JSON capture into the editor. Captures are unverified. Your sender’s secrets and headers are unnecessary. Use only test data.

Each temporary workspace lasts an hour and allows 20 captures, 25 incoming examples, 25 publications or replays combined and 100 changes. Test events stay inside Durablehooks. The editor accepts JSON up to 8,192 characters.

Choose **Save workspace** and sign in. In Activity, choose **Save workspace** to keep the incoming URL, test routes and latest test payloads, or **Keep this URL** for the address alone. Only future requests enter live Activity and count toward usage. Captures and test history expire. **Open test workspace** returns to your saved configuration. Real destinations require separate setup.

## Try a signed event locally

With Node.js 22.18 or later, run this without an account or a server.

```bash
npx durablehooks@latest demo
```

The demo starts a temporary handler. Look for a failed delivery followed by a successful replay, then checks for duplicate and tampered requests. The demo removes its history when it finishes.

## Connect your app

For a real request without an account, [get a test URL](/start), [test locally](/docs/local-development) or [use a coding agent](/docs/local-development#with-a-coding-agent).

:::Steps

### Sign in

Open the [dashboard](/app). For a new account, confirm the six-digit email code.

Already have a [test inbox](/start)? Sign in from the same browser before
the hour ends. Open **Receive → Incoming events** in the environment you want and choose
**Keep this URL**. Leave the URL in your provider's settings. New webhooks
count toward usage and appear under the source shown after you confirm.
Earlier test requests stay private and expire on schedule.

### Choose a sender

In **Receive → Incoming events**, choose **Set up forwarding** → **Change provider**. For your first webhook, **Guided setup** also opens the provider list.

No handler yet? Choose **Copy agent prompt** for a local test without sharing your webhook URL or secrets.

### Connect your app

Enter your app’s HTTPS URL. For localhost, choose **On my machine** and leave [dh listen](/docs/local-development#receive-real-webhooks) running.

- **Polar or GitHub** — [sign in to the provider](/docs/routing#connecting-polar-or-github) and approve the events, or choose **Manual**.
- **Stripe** — choose **Create source**, register the URL in Stripe and save that endpoint’s signing secret in Durablehooks. Events wait until you set it.
- **Any HTTP sender** — choose [how to verify it](/docs/verifying-signatures). **Add no check** preserves an existing check. On a new source your app must authenticate the sender.

### See it delivered

Send a sandbox event from your provider. In **Receive → Incoming events**, open it and check **Verified**, your app’s response and the change in your app. A **Test** event alone can’t confirm provider registration.

:::

## Next

- **Held** — check the source secret and [check again](/docs/verifying-signatures#checking-again).
- **Failed** — fix the handler and [review the destination before replaying](/docs/deliveries#replay). A replay can repeat work.
- **Delivered** — [verify the destination signature](/docs/signed-deliveries) in your app or [connect another endpoint](/docs/guides/fan-out).

## Signing in again

Email codes last ten minutes. Request another after a minute. **Forgot your password?** lets you reset by email and signs you out everywhere.

To add a passkey, open **Settings** → **Your account** → **Passkeys** within a day of signing in. Choose **Add a passkey** on a supported browser. Keep your password for recovery.

## From the terminal

With [dh installed](/docs/cli#install-the-cli), connect Stripe to your
local handler.

```bash
dh login
export ENV_ID="$(dh environments local --id)"
dh connect stripe --destination billing --listen --url http://localhost:3000/webhooks -e "$ENV_ID"
```

Register the printed URL in a Stripe sandbox. Enter that endpoint's signing
secret at the hidden prompt.

```bash
dh secrets set stripe -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

Keep `dh listen` running in a separate terminal. If your
handler checks `Stripe-Signature`, replace the development key with the
Stripe endpoint's signing secret. If it checks [Durablehooks signatures](/docs/signed-deliveries),
use the destination signing secret from `dh listen`. Restart the handler
after changing its configuration, then send a Stripe sandbox event.

```bash
dh requests list --source stripe --origin sender --verification verified --limit 1 -e "$ENV_ID"
```

`--origin sender` leaves out test events. Only `--verification verified`
means the signature passed. You can also check **Receive → Incoming events** instead.
