---
title: Developing on your machine
description: Your own local environment, connecting your computer to it with dh listen, and seeing when it is connected.
---

A provider cannot send a webhook to `localhost`. So while you build, it
sends to an environment of yours here, and `dh listen` on your computer
passes each webhook on to your app, wherever it runs on your machine. The
webhooks are stored here as usual: every screen shows them.

## Your local environment

Everyone in a workspace has a local environment of their own in it. Open the
environment menu at the top of the sidebar: under **Linked from a machine**,
**local** comes first. Until you open it for the first time it says **not
connected** and does not exist yet; choosing it makes it and opens it.

It is an ordinary environment in every other way: it has its own ingest
address, routing, keys, requests and deliveries, and every member of the
workspace can open it. Other members' local environments are listed below
yours, each with its owner's name.

## Connecting your machine

While no machine has connected, the **Overview** of your local environment
shows **Connect your machine**: the steps, in order, each with the command
to copy, written for this environment so there is nothing to fill in. It
shows them while routing connects nothing yet, or sends a destination
through your machine. Routing that sends every connection straight to its
destination needs no machine, and then the Overview says nothing of one.

:::Steps

### Sign dh in

`dh login --api-url <address>` opens the dashboard in your browser to
approve the sign-in. The page gives the address of this service's API.

### Point dh at this environment

`dh use <slug>` makes it the environment commands act on.

### Send a destination through your machine

Save the config file shown as `durablehooks.config.ts`, with your app's
address in place of the example's, and run `dh apply`. A destination
marked `via: "listen"` is sent by your machine, not from the cloud, so it
can be on `localhost`; one without it is refused there, since the cloud
sends only to public addresses. Once it is applied and a source is connected to that
destination, the step shows a check.

### Start listening

Run `dh listen` and leave it running.

:::

When it starts, `dh listen` prints the signing secret of each destination
it sends to: put it in your app as `DURABLEHOOKS_SIGNING_SECRET` to
[check each delivery](/docs/signed-deliveries#checking-it-in-your-app).
For a source that [verifies](/docs/verifying-signatures) as Stripe, it
also says that deliveries carry a fresh `Stripe-Signature` for your Stripe
secret, so your app's own Stripe check passes too. Each delivery's line
ends with `verified` when its webhook was.

The page says **Waiting for your machine** until one connects. When `dh listen`
connects, the sidebar says the machine's name and **online** at once, and the
Overview shows the environment as usual.

:::Callout{tone="note" title="Deliveries wait an hour for your machine"}
A delivery for your machine waits up to an hour for it to connect, then
fails. It is attempted once and not retried: replay it when your app is
ready. See [Deliveries](/docs/deliveries#replay).
:::

## Seeing whether it is connected

On every screen of an environment a machine listens to, the sidebar says how
the machine stands, under the environment's name: its name and **online**,
**last connected** with when, or **not connected** for one that never has.
It changes as `dh listen` starts and stops.

A computer that sleeps or loses its network without closing the connection
is shown as online for up to a little over a minute after it went, and
**last connected** says when it connected, not when it left.

When the machine that was connected is not, and routing still sends a
destination through it, the Overview says **Your machine is not
connected**, when it last was, and the one command that brings it back: `dh listen` with this environment named (`-e`), so it
listens to this one whichever environment `dh` was last pointed at.

One machine listens to an environment at a time. Starting `dh listen`
elsewhere takes over, and the first stops.

## From the terminal

```bash
dh listen                    # send this environment's via: "listen" deliveries here
dh listen --name desk        # call this machine something else
dh listener                  # which machine is listening, and whether it is online
dh trigger stripe payment_intent.succeeded   # a Stripe test event, signed with your source's secret
```

`dh listen` sends only to this machine unless told `--allow-host`. With a
source that verifies, `dh trigger` sends one of its provider's events,
signed with the source's own secret, so you can try your app's handler
with nothing set up at the provider. See
[the CLI reference](/docs/cli#listening-on-your-machine).
