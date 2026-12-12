---
title: Developing on your machine
description: Simulate webhooks offline, then deliver real events to your app through dh listen.
---

## Try a failed delivery

With Node.js 22.18 or later and npm, run

```bash
npx durablehooks@latest demo
```

A temporary app on your machine receives a signed Polar subscription event.
You don't need a public URL, an account or a provider key.

| Response | What happened                                                           |
| -------- | ----------------------------------------------------------------------- |
| 503      | The app was unavailable. The CLI saved the event.                       |
| 204      | The app recovered. Replaying the event sent one notification.           |
| 204      | A second replay had the same webhook ID. The app ignored the duplicate. |
| 401      | The app rejected a request with a changed body.                         |

The demo uses its own development key and history and removes them when it
finishes. Add `--json` for a script.

## Use dh in a project

The demo runs once through `npx`. To use the `dh` commands below, install
the CLI and open a terminal in your app's directory.

```bash
npm install -g durablehooks
```

[Try your own handler](#test-a-handler-without-an-account) or
[use a coding agent](#with-a-coding-agent).

## With a coding agent

[Install the CLI](/docs/cli#install-the-cli), then copy this prompt to an
agent working in your app. Change the event to one you need.

```text
Build a local handler for Stripe invoice.paid using the conventions of
this app. Use dh dev stripe --to localhost:3000/billing --json, adjusting
the port and route for the app. Read the development key from the returned
signingKeyFile in the app. Never print the key or commit it.
Verify the signature on the raw bytes. Use dh trigger stripe invoice.paid --dev
--repeat 2 --json and prove that the business action happens only once.
Reject --fault tampered. Show the delivery ID, response codes and test
results. Keep the work local. Do not use production data or credentials.
```

With an MCP client, start `dh mcp --dev` in the same directory after
selecting the handler. See the [CLI reference](/docs/cli#development-and-delivery-results)
for the available tools.

## Test a handler without an account

From your project directory, choose an event and point the CLI at your
handler. Adjust the port and path to match your app.

```bash
dh events polar
dh example polar subscription.active
dh dev polar --to localhost:3000/webhooks
```

Run the `export DURABLEHOOKS_SIGNING_SECRET=…` line that `dh dev` prints.
Start your app in that shell and use this variable to verify the request.
From a second terminal in the same project, run

```bash
dh trigger polar subscription.active --dev --json
dh inspect latest
dh replay latest
dh scenario polar subscription-lifecycle
```

`dh dev` remembers one loopback HTTP target for this working directory
and exits. Subdirectories inherit the nearest active session and its fixtures.
Run `dh dev` again to see the current target. Use `dh trigger --dev` in scripts
and agent prompts so a missing session fails before any API call.

You can name the source after its role. For example, `dh dev billing --as polar --to localhost:3000/polar`
makes Polar examples available through `dh events billing`, `dh trigger billing subscription.active --dev`
and `dh scenario billing subscription-lifecycle`. Your own files still live under
`.durablehooks/fixtures/billing/`.

An unfamiliar source sends unsigned requests unless you select a signing
preset such as `dh dev analytics --as standard-webhooks --to localhost:3000/hook`.

Each local trigger sends a POST directly to the handler. A non-2xx response
or a connection failure exits 1. The JSON result includes a `dev_` ID and
attempts, with no payload, headers or response body. To see the original
local body privately, run `dh inspect latest --body`. Replay sends the
original payload again with a fresh signature to the same handler. Use
`--repeat 2` to test duplicates (up to 20). All copies share a delivery ID.
The command exits 1 if any copy fails. A later replay reports its own result.
Use `--seed` to repeat generated
resource identifiers with current timestamps. Try `--fault tampered`,
`stale`, `unsigned` or `wrong-secret` to check your handler rejects bad
signatures. Stale requires a scheme that signs time. For a token check such
as GitLab, use `--fault unsigned`. Editing the body leaves the token valid.

For a sender without a built-in example, send its body directly.

```bash
dh dev analytics --to localhost:3000/hook
dh trigger --dev --data '{"event":"signed_up","distinct_id":"example_001"}'
dh fixtures save latest --name signup --reviewed
dh trigger analytics signup --dev
```

Review the saved JSON in `.durablehooks/fixtures/analytics/signup.json`.
Here `--reviewed` keeps the synthetic event name so the handler can route it. The CLI masks strings and numbers by default and excludes headers. Keys,
booleans and structure can still be sensitive. Use `--reviewed` only with
safe values. A project scenario is an array of fixture names such as
`["signup","activated"]` in `.durablehooks/scenarios/analytics/onboarding.json`.
Run it with `dh scenario analytics onboarding`. The CLI checks every fixture before
sending the first event. It sends events in order and reports each
response. If a later send cannot start, the results already recorded are
still returned. Real deliveries can arrive out of order.

Before each local send, the CLI saves an entry in `unconfirmed`. It removes
that entry when it saves the result. If a process stops between those
writes, the handler may already have acted. Check the effect in the app
before replaying, even if you see an earlier success.

Local history keeps the last 50 results and 50 unconfirmed entries for each of 100 deliveries per
directory. Active replays and repeats keep their records until they finish,
so the count can temporarily exceed 100. Original bodies and supplied headers are stored on disk
under the CLI configuration directory in `development/`. Use synthetic
data. `dh dev --stop` deselects this target and retains the files. While a
session is active, `dh trigger` uses it even with a configured API key.
If you also set `--environment`, `--api-url` or their environment variables,
choose a mode before sending. Use `--dev` to keep the event on this machine.
Use `--hosted -e <environment>` to send through the configured API.
For a locally running Durablehooks stack, unset `DURABLEHOOKS_API_URL`
and omit `--api-url` before using `--local`. You can leave both in place
with `--dev`. Other managed commands keep their usual API target.

## Receive real webhooks

[Sign in or create an account](/app/sign-up), then open your
[local environment](/docs/local-development#your-local-environment).
For [Polar or GitHub](/docs/cli#provider-connections), use the built-in setup.
For a custom sender, authenticate the sender **before** connecting your app.
The Durablehooks destination signature verifies the delivery from
Durablehooks. It cannot authenticate the original sender.

The example below assumes the sender uses Standard Webhooks and you have
its signing secret. For another scheme, choose a matching
[signature check](/docs/verifying-signatures). If your sender has no
supported check, keep the handler inactive until it can independently
authenticate the original request and reject invalid requests.

In an empty test environment, start with a source that has no destination.
Save this as `durablehooks.config.ts`. In an existing environment, add the
source to your current config instead. `dh apply` replaces the whole routing
configuration.

```ts
export default {
  sources: { analytics: { verify: "standard-webhooks" } },
  destinations: {},
  connections: [],
};
```

```bash
dh login
export ENV_ID="$(dh environments local --id)"
dh apply -e "$ENV_ID"
dh secrets set analytics -e "$ENV_ID"
dh trigger analytics --hosted -e "$ENV_ID" --data '{}' --fault unsigned --json
dh trigger analytics --hosted -e "$ENV_ID" --data '{}' --json
```

Enter the sender's signing secret at the hidden prompt. Check that the
unsigned request is held and the signed test is verified. Stop if either
check fails. If the provider only issues a secret after registration,
enable verification in blocking mode with no destination first. Confirm
unsigned requests are held before registering, then set the secret and
repeat both tests. Keep report mode off.

Now connect the verified source. `dh connect custom` preserves its checks
but cannot set them up for you. Keep your handler stopped during setup.

```bash
dh connect custom --source analytics --listen --url http://127.0.0.1:3000/hook -e "$ENV_ID"
dh routing -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

Confirm the source still enforces verification. For Standard Webhooks,
replace your app's local development key with the **destination signing
secret** printed by `dh listen` (`DURABLEHOOKS_SIGNING_SECRET`). Keep secrets
out of logs and agent prompts. Start the handler with delivery verification
enabled, then register the ingress URL if you haven't already. For a verified
Stripe source, check Stripe's own signature using its provider endpoint secret.

From another terminal, set `ENV_ID` with the same export command and run a test through managed delivery.

```bash
dh trigger analytics --hosted -e "$ENV_ID" --data @.durablehooks/fixtures/analytics/signup.json --wait --json
```

This sends to every connected destination and can cause real changes.
The dashboard shows the same request. On its timeline, **Copy for agent**
copies IDs, states and a read-only summary command. Use a separate
environment and an HTTPS destination for production retries.

## Reproduce a managed request locally

For a JSON request from the analytics source, copy the request ID from
its timeline and run the following in your project.

```bash
dh fixtures capture <request-id> -e "$ENV_ID" --name regression
```

Only the masked body goes into `.durablehooks/fixtures/analytics/regression.json`.
Review keys and booleans for private data, then replace placeholders with
synthetic values, including the event name. Run `dh trigger analytics regression --dev`
to reproduce the shape on localhost without replaying to real destinations.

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
dh trigger stripe payment_intent.succeeded --hosted   # a Stripe test event, signed with your source's secret
```

`dh listen` sends only to this machine unless told `--allow-host`. With a
source that verifies, `dh trigger` sends one of its provider's events,
signed with the source's own secret, so you can try your app's handler
with nothing set up at the provider. See
[the CLI reference](/docs/cli#listening-on-your-machine).
