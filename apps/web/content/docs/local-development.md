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
environment's name in the bar across the top: under **Linked from a machine**,
**local** comes first. Until you open it for the first time it says **not
connected** and does not exist yet; choosing it makes it and opens it.

It is an ordinary environment in every other way: it has its own ingest
address, routing, keys, requests and deliveries, and every member of the
workspace can open it. Other members' local environments are listed below
yours, each with its owner's name.

## Connecting your machine

A new local environment opens on **Get started**, as any environment does
([Quickstart](/docs/quickstart)), with one more step. Under **Send it to
your app**, give your app's address on your machine, such as
`http://localhost:3000/webhooks`, and choose **Connect**: on your local
environment the destination is sent by your machine (`via: "listen"`), not
from the cloud, so it can be on `localhost`. A destination added with
**Add destination** on **Connections** is sent the same way.

Then **Start listening** gives the commands, in order, each to copy,
written for this environment so there is nothing to fill in:

:::Steps

### Sign dh in

`dh login --api-url <address>` opens the dashboard in your browser to
approve the sign-in.

### Point dh at this environment

`dh use <slug>` makes it the environment commands act on.

### Start listening

Run `dh listen` and leave it running.

:::

The step says **Waiting for your machine…** until one connects, then ticks
with the machine's name, and **See it delivered** shows what your app
answered.

In a config file, a destination marked `via: "listen"` is sent through
your machine in the same way; one without it is refused for `localhost`,
since the cloud sends only to public addresses
([Routing](/docs/routing#destinations)).

When it starts, `dh listen` prints the signing secret of each destination
it sends to: put it in your app as `DURABLEHOOKS_SIGNING_SECRET` to
[check each delivery](/docs/signed-deliveries#checking-it-in-your-app).
For a source that [verifies](/docs/verifying-signatures) as Stripe, it
also says that deliveries carry a fresh `Stripe-Signature` for your Stripe
secret, so your app's own Stripe check passes too. Each delivery's line
ends with `verified` when its webhook was.

When `dh listen` connects, the bar across the top says the machine's name
and **online** at once.

:::Callout{tone="note" title="Deliveries wait an hour for your machine"}
A delivery for your machine waits up to an hour for it to connect, then
fails. It is attempted once and not retried: replay it when your app is
ready. See [Deliveries](/docs/deliveries#replay).
:::

## Seeing whether it is connected

On every screen of an environment a machine listens to, the bar across the
top says how the machine stands, after the environment's name: its name and **online**,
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
