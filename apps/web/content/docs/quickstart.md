---
title: Quickstart
description: Connect a provider, verify its first webhook and see how your app responded.
---

Hosted signup requires an invitation during the private preview.
[Sign in or create an account](/app/sign-up) with your invited email.
To test a handler without an account, [start on localhost](/docs/local-development) or
[use a coding agent](/docs/local-development#with-a-coding-agent).

:::Steps

### Sign in

Open the [dashboard](/app). If this is your first time, create an account
and confirm your address with the six-digit code in your email. Your
`Personal` workspace opens on **Get started**.

### Choose a sender

Pick your provider. Choose **Other provider** if it isn't listed. If you
haven't written a handler yet, **Copy agent prompt** gives your coding agent
a local test for your choice. It leaves out your webhook URL and secrets.

To try delivery without a provider, choose **Test event** or **curl** instead.
Send the sample, enter the URL of a test handler and choose **Connect**.
Durablehooks forwards the sample to that handler. Use a separate source for
your provider so you can verify its signatures.

### Connect your app

Enter your app's public HTTPS endpoint, such as
`https://example.com/webhooks`. If the app runs on localhost, choose
**On my machine** first. This opens a [local environment](/docs/local-development#your-local-environment)
and shows how to run `dh listen`. Leave it running while testing.

- For **Polar** or **GitHub**, [sign in to your provider](/docs/routing#connecting-polar-or-github)
  if offered. Review the events and approve access. Durablehooks registers
  the webhook and saves the signing secret. **Manual** lets you do this yourself.
- For **Stripe**, choose **Create protected endpoint**. Copy your new
  Durablehooks URL into Stripe's webhook settings. Return to Durablehooks
  and set the signing secret for that endpoint. Until then, incoming events
  are held.
- For **Other provider**, name the source and select how the sender signs.
  For a [custom HMAC or shared token](/docs/verifying-signatures#a-sender-of-your-own),
  configure verification in code before connecting. If you skip verification,
  your app must authenticate the sender itself.

### See it delivered

Send a sandbox event from the provider. In **Requests**, open that event.
**Verified** means the signature matched. Check the delivery for your
app's HTTP response and confirm the intended change in your app.

A **Test** badge means Durablehooks generated the event. Use it to test
your handler. A provider event also tests registration and the real signing key.

If an event is held, open the verification details and check the secret.
If delivery failed, fix the handler, then choose **Replay delivery**.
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
- [Inspecting requests](/docs/inspecting): the Requests list, its filters,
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

To try Stripe on your machine, register the URL printed by `dh connect`
in a Stripe sandbox. Use that endpoint's signing secret at the hidden prompt.
Keep the handler's [delivery check](/docs/signed-deliveries) enabled.

```bash
dh login
export ENV_ID="$(dh environments local --id)"
dh connect custom --source billing --verify stripe --listen --url http://localhost:3000/webhooks -e "$ENV_ID"
dh secrets set billing -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

[The CLI](/docs/cli) covers every command.
