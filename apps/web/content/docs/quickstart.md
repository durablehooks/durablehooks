---
title: Quickstart
description: Receive your first webhook, connect its source to your app, and see it delivered.
---

:::Steps

### Sign in

Open the dashboard at [/app](/app) and sign in, or choose **Create an
account** the first time. A new account confirms its email address first:
we mail it a six-digit code, and **Check your email** asks for it. The code
works for 10 minutes; **Send the code again** if it has not come, after a
minute. Entering it signs you in. Your first sign-in gives you a workspace,
`Personal`, with one environment, `production`, and opens its **Overview**.

Forgotten your password? Choose **Forgot your password?** under the
password, give your address, and enter the code we mail to it with a new
password. Setting it signs you out everywhere you were signed in.

Where your Durablehooks offers passkeys, you can sign in without typing
your password. Open **Settings**, and under **Your account** choose
**Passkeys**, then **Add a passkey**: your browser asks for your
fingerprint, face or PIN, and the passkey is listed with its name. From
then on, choose **Sign in with a passkey** under the password; no email
address is asked for. Your password still works beside it, and is how you
get back in if you lose the device. **Rename** and **Remove** are beside
each passkey. A passkey is added within a day of signing in: if it has
been longer, Settings says **Sign in again to add a passkey**. If there is
no **Passkeys** in Settings, your deployment does not offer them, or your
browser cannot use them.

### Find your ingest address

A new environment's Overview has a card, **Send your first webhook**, with a
`curl` command that posts to your ingest address. The address is also under
**Settings**, as **Send webhooks to**.

### Send a webhook

Copy the command with **Copy the command** and run it in a terminal. Or give
the address to a provider, with a source on the end: `<ingest address>/stripe`
for Stripe.

### Find it

Open **Requests**. The webhook is there within a few seconds, with its source
and size; the list stays up to date while it is open (**Live**). Select it to
see its headers and body. Under **Deliveries** it says **Sent nowhere**: its
source is not connected to anything yet.

### Connect the source to your app

Connecting a source to your app cannot be done in the dashboard yet: you
write it in a config file and apply it with `dh`, the CLI.

```ts [durablehooks.config.ts]
import { defineConfig } from "durablehooks/config";

export default defineConfig({
  destinations: {
    app: { url: "https://example.com/webhooks/stripe" },
  },
  connections: [{ source: "stripe", destination: "app" }],
});
```

```bash
dh login --api-url <api address>
dh apply
```

**Connections** then shows `stripe` and where it goes. [Routing](/docs/routing)
covers this in full.

### See it delivered

Send another webhook to `<ingest address>/stripe`. Its page under
**Requests** now shows a delivery to `app`, with each attempt and what your
app answered.

:::

## Next

- [Receiving webhooks](/docs/receiving): what a provider is answered, and
  the limits.
- [Deliveries](/docs/deliveries): what each status means.
- [Inspecting requests](/docs/inspecting): the Requests list, its filters,
  and the Overview's numbers.
