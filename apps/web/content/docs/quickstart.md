---
title: Quickstart
description: Receive your first webhook, connect its source to your app, and see it delivered.
---

Hosted signup requires an invitation during the private preview.
[Sign in or create an account](/app/sign-up) with your invited email.
To test a handler without an account, [start on localhost](/docs/local-development) or
[use a coding agent](/docs/local-development#with-a-coding-agent).

:::Steps

### Sign in

Open the dashboard at [/app](/app) and sign in, or choose **Create an
account** the first time. A new account confirms its email address first:
we mail it a six-digit code, and **Check your email** asks for it. If you
reloaded the page or came back to it later, it also asks for **Your
account's password**: whoever confirms the address chooses the password,
so enter the one you chose again. The code works for 10 minutes; **Send the
code again** if it has not come, after a minute. **Confirm and sign in**
signs you in. Your first sign-in gives you a workspace, `Personal`, with
one environment, `production`, and opens it on **Get started**.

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

### Send a webhook

A new environment opens on **Get started**, which takes it to its first
delivered webhook, each step ticking itself once done. Under **Send a
webhook**, choose how:

- **curl**: **Copy the command** and run it in a terminal. It posts a small
  JSON body to your ingest address, as the source `hello`.
- **Test event**: **Send test event** sends one from the dashboard.
- **Provider**: choose a provider for the address to give it, such as
  `<ingest address>/stripe` for Stripe, and where in the provider's
  dashboard it goes.

Within a few seconds the step names the webhook, with a link to it.

### Send it to your app

Under **Send it to your app**, give your app's URL and choose **Connect**.
The webhook's source is connected to your app: your app becomes a
destination, `app`, and every webhook from that source is delivered to
it from then on. The webhook you just sent is sent on too, so you do not
have to send another.

The URL must be a public address on the internet (see
[Destinations](/docs/routing#destinations)). To deliver to an app on your
own machine, use your [local environment](/docs/local-development).

### See it delivered

**See it delivered** shows what your app answered, such as `200 OK · 84
ms`, and **Open timeline** opens the webhook's page, with each attempt.

:::

**Copy agent prompt**, at the top of **Get started**, copies a prompt for a
coding agent to write the route in your app that takes these webhooks.
Get started stays in the sidebar until a webhook is delivered; after
that, it is under **Settings**.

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

## From the terminal

```bash
dh login --api-url <api address>
dh send hello -d '{"type":"hello.sent"}'   # send a webhook
dh requests list                           # see it, and what came of it
```

[The CLI](/docs/cli) covers every command.
