---
title: Quickstart
description: Connect a provider, verify its first webhook and see how your app responded.
---

[Sign in or create an account](/app/sign-up). To test a handler without an
account, [start on localhost](/docs/local-development) or
[use a coding agent](/docs/local-development#with-a-coding-agent).

:::Steps

### Sign in

Open the [dashboard](/app). If this is your first time, create an account
and confirm your address with the six-digit code in your email. Your
`Personal` workspace opens on **Activity**, with a **Capture URL** to
copy: send it anything to see what arrives, before setting up a sender.

Already have a [test inbox](/start)? Sign in from the same browser before
the hour ends. Open **Activity** in the environment you want and choose
**Keep this URL**. Leave the URL in your provider's settings. New webhooks
count toward usage and appear under the source shown after you confirm.
Earlier test requests stay private and expire on schedule.

### Choose a sender

In **Activity**, choose **Set up forwarding** for any HTTP sender.
For a provider preset, choose **Set up forwarding** → **Change provider**.
If you haven't received a webhook yet, **Guided setup** opens the presets directly.

If you haven't written a handler yet, **Copy agent prompt** gives your coding agent
a local test for your choice. It leaves out your webhook URL and secrets.

To try delivery without a provider, choose **Test event** or **curl** instead.
Send the sample, enter the URL of a test handler and choose **Connect**
once Get started has checked the sample. Durablehooks forwards the sample
to that handler once. Use a separate source for your provider so you can
verify its signatures.

### Connect your app

Enter your app's public HTTPS endpoint, such as
`https://example.com/webhooks`. If the app runs on localhost, choose
**On my machine** first. This opens a [local environment](/docs/local-development#your-local-environment)
and shows how to run `dh listen`. Leave it running while testing.

- For **Polar** or **GitHub**, [sign in to your provider](/docs/routing#connecting-polar-or-github)
  if offered. Review the events and approve access. Durablehooks registers
  the webhook and saves the signing secret. **Manual** lets you do this yourself.
- For **Stripe**, choose **Create source**. Copy your new
  Durablehooks URL into Stripe's webhook settings. Return to Durablehooks
  and set the signing secret for that endpoint. Until then, incoming events
  are held.
- For **Any HTTP sender**, name the source and select how the sender signs.
  For a [custom HMAC or shared token](/docs/verifying-signatures#a-sender-of-your-own),
  configure verification in code first. Enter that source's exact name and
  choose **Add no check** to keep its existing check. On a new source this
  leaves verification to your app.

### See it delivered

Your app can check the provider's signature, the Durablehooks signature,
or both. The Stripe SDK's check uses the Stripe endpoint's signing secret.
To confirm a delivery came from Durablehooks, check its
[Standard Webhooks signature](/docs/signed-deliveries) with the
destination signing secret: follow **Signing secret** under **Sends to**
on the source page and select **Reveal** beside your destination. Store
each key privately in your app.

Send a sandbox event from the provider. In **Activity**, open that event.
**Verified** means the signature matched. The source page then shows it
in its **Last from** card, with your app's HTTP response for each
destination. Confirm the intended change in your app.

A **Test** badge means Durablehooks generated the event. Use it to test
your handler. A provider event also tests registration and the real signing key.

If an event is held, open the verification details and check the secret.
If delivery failed, fix the handler, then choose **Replay delivery**.
It goes to the destination's current URL, or the URL it last used if the
destination was removed or moved to or from `dh listen`.
A replay can repeat actions in your app. [Handle duplicates](/docs/signed-deliveries)
before confirming a replay.

:::

## Next

- [Routing](/docs/routing): more destinations, fan-out, and the config
  file.
- [Receiving webhooks](/docs/receiving): what a provider is answered, and
  the limits.
- [Verifying signatures](/docs/verifying-signatures): check that each
  webhook came from its provider, and hold back what did not.
- [Deliveries](/docs/deliveries): what each status means.
- [Inspecting requests](/docs/inspecting): the Activity list, its filters,
  and the Overview's numbers.

## Signing in again

Your confirmation code works for ten minutes. If you leave and come back,
enter the account password again. After a minute you can request another code.

Forgotten your password? Choose **Forgot your password?** under the
password, give your address, and enter the code we mail to it with a new
password. Setting it signs you out everywhere you were signed in.

You can also sign in with a passkey, without typing your password. Open
**Settings**, and under **Your account** choose **Passkeys**, then **Add a
passkey**: your browser asks for your fingerprint, face or PIN, and the
passkey is listed with its name. From then on, choose **Sign in with a
passkey** below **Sign in**; no email address is asked for. Your password
still works beside it, and is how you get back in if you lose the device.
**Rename** and **Remove** are beside each passkey. A passkey is added
within a day of signing in: if it has been longer, Settings says **Sign in
again to add a passkey**. If there is no **Add a passkey**, your browser
cannot make one.

## From the terminal

With [dh installed](/docs/cli#install-the-cli), connect Stripe to your
local handler. If `dh connect --help` doesn't list Stripe, use **Get started**
in the dashboard.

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
means the signature passed. If `dh requests list --help` lacks `--origin`,
check **Activity** in the dashboard instead.
