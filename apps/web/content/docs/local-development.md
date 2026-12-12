---
title: Developing on your machine
description: Simulate webhooks offline, then deliver real events to your app through dh listen.
---

## Test a handler without an account

Start your app, then work in one project directory. Choose the address of
your own HTTP handler. You can run the first two commands before the
handler exists.

```bash
dh events polar
dh example polar subscription.active
dh dev polar --to localhost:3000/polar
dh trigger polar subscription.active --json
dh inspect latest
dh replay latest
dh scenario polar subscription-lifecycle
```

`dh dev` remembers one loopback HTTP target for this working directory
and exits. It prints the path to a private development key for a signing
preset. Give that key to your handler through your local secret configuration.
An unfamiliar source sends unsigned requests unless you select a signing
preset such as `dh dev analytics --as standard-webhooks --to localhost:3000/hook`.

Each local trigger sends a POST directly to the handler. A non-2xx response
or a connection failure exits 1. The JSON result includes a `dev_` ID and
attempts, with no payload, headers or response body. To see the original
local body privately, run `dh inspect latest --body`. Replay sends the
original payload again with a fresh signature to the same handler. Use
`--repeat 2` to test duplicates (up to 20). Use `--seed` to repeat generated
resource identifiers with current timestamps. Try `--fault tampered`,
`stale`, `unsigned` or `wrong-secret` to check your handler rejects bad
signatures. Stale requires a scheme that signs time.

For a sender without a built-in example, send its body directly.

```bash
dh dev analytics --to localhost:3000/hook
dh trigger --data '{"event":"signed_up","distinct_id":"example_001"}'
dh fixtures save latest --name signup
dh trigger analytics signup
```

Review the saved JSON in `.durablehooks/fixtures/analytics/signup.json`.
The CLI masks strings and numbers by default and excludes headers. Keys,
booleans and structure can still be sensitive. Use `--reviewed` only with
safe values. A project scenario is an array of fixture names such as
`["signup","activated"]` in `.durablehooks/scenarios/analytics/onboarding.json`.
Run it with `dh scenario analytics onboarding`. A scenario sends each event
in order and reports each response. Real deliveries can arrive out of order.

The local history keeps up to 100 deliveries per directory with the last
50 attempts each. Original bodies and supplied headers are stored on disk
under the CLI configuration directory in `development/`. Use synthetic
data. `dh dev --stop` deselects this target and retains the files. While a
session is active, `dh trigger` uses it even with a configured API key.
Use `--hosted -e <environment>` to explicitly use the API or `--local` for
a locally running Durablehooks stack. Other managed commands keep their
usual API target.

## Receive real webhooks

To give the sender a public URL, sign in and create or open your
[local environment](/docs/local-development#your-local-environment).
Set `ENV_ID` to its ID. For example, to connect a provider yourself, run

```bash
dh login
dh environments local --json
dh connect custom --source analytics --listen --url http://127.0.0.1:3000/hook -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

Register the printed ingress URL with the sender. Custom setup does not
configure sender verification. Configure [signature checks](/docs/verifying-signatures)
before trusting events. For Polar or GitHub, see [provider connections](/docs/cli#provider-connections).

From another terminal, run a test through managed delivery.

```bash
dh trigger analytics --hosted -e "$ENV_ID" --data @.durablehooks/fixtures/analytics/signup.json --wait --json
```

This sends to every connected destination and can cause real changes.
The dashboard shows the same request. On its timeline, **Copy for agent**
copies IDs, states and a read-only summary command. Use a separate
environment and an HTTPS destination for production retries.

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
**New connection** on **Connections** is sent the same way.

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
