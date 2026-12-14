---
title: Quickstart
description: Connect a provider and confirm that a signed event reaches your app.
---

## Try a webhook in your browser

Choose **Open sandbox** in [Get started](/start). Send a signed event. Billing returns 503 on its first attempt. Choose **Replay failed delivery**, then **Test duplicate handling**. You should see two successful Billing attempts and one access grant. Under **More tests**, try **Tamper with body** to see verification stop a request before delivery, or switch to **Send** to publish an invoice to an example subscriber.

Your one-hour sandbox allows 25 incoming examples, 25 publications or replays combined and 100 changes in total. Reset keeps these counts. The example apps run internally with manual replays. They never receive your inbox contents.

Open **Inbox** to receive up to 20 real test requests. Sign in from the same browser and choose **Keep this URL** in Activity before expiry to use the address in production. Only future traffic moves. Configure real forwarding in the workspace. If you published an example, choose **Review invoice.paid subscriber** to edit the recipient and topic, enter your endpoint and confirm future deliveries. Nothing is sent on signup.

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
