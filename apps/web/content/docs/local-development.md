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

From your project directory, point the CLI at your handler. Adjust the port
and path to match your app.

```bash
dh dev polar --to localhost:3000/webhooks
```

Run the `export` line printed by `dh dev`. Start your app in that shell.
For Polar, use `DURABLEHOOKS_SIGNING_SECRET` to verify the raw request body.
For Stripe, `dh dev stripe` with your handler URL prints `STRIPE_WEBHOOK_SECRET`.
When several sources use the same signing method, use the variable printed
for each source.

From a second terminal in the same project, run

```bash
dh trigger polar subscription.active --dev --json
dh inspect latest
```

If the delivery failed, read your handler's logs, fix it and run
`dh replay <dev_id>` with the failed delivery's ID. If it was the last
event you sent across all selected sources, `dh replay latest` works too.
Replay runs the handler again and can repeat side effects.

Use `dh events polar` to list other examples and
`dh example polar subscription.active` to preview the payload. To test a
sequence of events, run `dh scenario polar subscription-lifecycle`.
`dh trigger --as github --list` lists a provider's bundled events before
you choose a handler or sign in. CLI 0.0.5 and earlier don't have it:
run `dh events github` instead.

For GitHub Actions, `workflow_run.completed` is a CI run that failed on its
first attempt and `workflow_run.completed.rerun` the same run passing on
attempt 2, each with its own `X-GitHub-Delivery`.
`dh scenario github ci-rerun` sends both, in order, for one run, built at
the same moment so their times agree. Give the two triggers the same
`--seed` to send them one at a time. These events need a CLI newer than
0.0.5. Until one is published, save a run's JSON body as
`.durablehooks/fixtures/github/ci-failed.json` and send it with
`dh trigger --dev github ci-failed -H 'x-github-event: workflow_run' -H 'x-github-delivery: <new UUID>'`.

`dh dev` remembers a loopback HTTP target for each source in this
directory and exits. Subdirectories inherit the nearest active session,
including its fixtures, and `dh dev` run there adds to it. Run `dh dev`
again to see every target and whether its signing key is ready. Use
`dh trigger --dev` in scripts and agent prompts so a missing session fails
before any API call.

Run `dh --version` to check your CLI. Version 0.0.3 keeps one target per
directory, so selecting another source replaces it, and `dh dev` in a
subdirectory starts a separate session. Later sections note other
behaviour that differs in 0.0.3.

You can name the source after its role. For example, `dh dev billing --as polar --to localhost:3000/polar`
makes Polar examples available through `dh events billing`, `dh trigger billing subscription.active --dev`
and `dh scenario billing subscription-lifecycle`. Your own files still live under
`.durablehooks/fixtures/billing/`.

An unfamiliar source sends unsigned requests unless you select a signing
preset such as `dh dev analytics --as standard-webhooks --to localhost:3000/hook`.

One app can take several senders. Select each source, then name the source
when you trigger. This needs a CLI newer than 0.0.3.

```bash
dh dev stripe --to localhost:3000/stripe
dh dev analytics --as standard-webhooks --to localhost:3000/analytics
dh trigger stripe invoice.paid --dev
dh trigger analytics --dev --data '{"event":"signed_up"}'
dh dev analytics --stop
```

Each source has its own key file. Selecting a source again with a new
address or `--as` replaces only that source's target. Its earlier
deliveries do not replay to the new target. Select the original again to
replay them. `dh dev analytics --stop` deselects one source.

Each local trigger sends a POST directly to the handler. Without `--fault`,
a non-2xx response or a connection failure exits 1. The JSON result includes a `dev_` ID and
attempts, with no payload, header values or response body. Each attempt
lists in `sentHeaders` the names of the headers the CLI set for it. In the
terminal, a failure's `Sent headers` line names them for the last attempt
only. Neither proves they reached the handler. A failure can
include a `hint` for its status. When available, `next` suggests a command.
For a failed delivery, that can be a replay or `dh dev` to check your setup.
It is never a replay once any attempt on that ID got a 2xx, such as a fault
the handler accepted or a repeat whose later copy passed. The handler may
already have acted, and the `hint` says so. `dh replay` still sends it if
you run it.
For a successful one, it can be a new test with a bad signature or a duplicate.
A body that still has a masked fixture's `"[redacted]"` values adds a
`warning` ([Reproduce a managed request locally](#reproduce-a-managed-request-locally)).
CLI 0.0.3 returns the attempts without `sentHeaders`, `hint`, `next` or
`warning`.

To read your handler's answer, add `--response` to `dh trigger --dev` or
`dh replay` in your own terminal. It comes with a new send, so your handler
runs its side effects again, and shows that send's answer only. The CLI reads up to 2 KiB and
30 lines of text for at most 2 seconds after the response starts.
Terminal control characters are shown as text. Values the CLI sent in
headers and the development key are replaced with `[redacted]` as raw text,
JSON-escaped and URL-encoded. Other encodings, such as base64, and other
private data your app returns can still show. Keep the output out of logs and chat. The answer
is never saved, and never goes into `--json`, a pipe or the MCP tools.
Asking for it elsewhere, or with `--hosted`, is refused before anything is
sent. CLI 0.0.3 has no `--response`.

To see the original local body privately, run `dh inspect latest --body`. Replay sends the
original payload again with a fresh signature to the same handler. Use
`--repeat 2` to test duplicates (up to 20). All copies share a delivery ID.
The command exits 1 if any copy fails. A later replay reports its own result.
Use `--seed` to repeat generated
resource identifiers with current timestamps. Try `--fault tampered`,
`stale`, `unsigned` or `wrong-secret` to check your handler rejects bad
signatures. Stale requires a scheme that signs time. For a token check such
as GitLab, use `--fault unsigned`. Editing the body leaves the token valid.

With `--fault`, the test passes only when the handler answers 400, 401 or 403. A 2xx, redirect, 404, 405, 429, server error or no response exits 1.
The result shows the status, the fault and a `note`. A rejection alone does
not show that the signature check caused it. First run the same trigger,
with the same body, headers and seed, with only `--fault` removed, and
confirm a 2xx. The CLI never sends that control for you. Replay sends a
delivery again with its original fault.
CLI 0.0.3 exits 1 for every non-2xx, including the expected rejection.
Check the attempt's status there instead.

For a sender without a built-in example, send its body directly. An event
name with no example and no project file says which are built in and
where to save one. Event names are letters, digits and `. _ - / :`.

For a GitHub event without an example, name it as GitHub does and pass
its body: `dh trigger --dev github workflow_job.completed -d @event.json`
sends `X-GitHub-Event: workflow_job` and a new `X-GitHub-Delivery`. A
`--repeat` or a replay sends the same delivery again, as GitHub's
redelivery does, and `-H` replaces either header. A project file carries
only its body, and its name is yours, so pass the event with
`-H 'x-github-event: workflow_job'` when you trigger it. For other
providers, pass the header they name events in, such as
`-H 'x-shopify-topic: orders/updated'`.

```bash
dh dev analytics --to localhost:3000/hook
dh trigger analytics --dev --data '{"event":"signed_up","distinct_id":"example_001"}'
dh fixtures save latest --name signup --reviewed
dh trigger analytics signup --dev
```

Review the saved JSON in `.durablehooks/fixtures/analytics/signup.json`.
Here `--reviewed` keeps the synthetic event name so the handler can route it. The CLI masks strings and numbers by default and excludes headers. Keys,
booleans and structure can still be sensitive. Use `--reviewed` only with
safe values. A project scenario is an array of fixture names such as
`["signup","activated"]` in `.durablehooks/scenarios/analytics/onboarding.json`.
Run it with `dh scenario analytics onboarding`. The CLI checks every step
and fixture before sending the first event, and names each step that is
wrong. It sends events in order and reports each response. If a later
send cannot start, the results already recorded are still returned. Real
deliveries can arrive out of order.

GitHub names each event in the `x-github-event` header, which a project
fixture doesn't keep, and the CLI never takes it from the file's name. In
a GitHub scenario, name a project fixture's event in its step:

```json
[
  "workflow_run.completed",
  { "fixture": "custom-job-qa", "githubEvent": "workflow_job" }
]
```

`githubEvent` is GitHub's event name in lower case, without the action.
Each step gets a new `x-github-delivery`. Name built-in events, such as
`workflow_run.completed`, alone. A scenario written for an older CLI that
names a GitHub project fixture alone is refused before anything is sent,
with the step to write instead. Object steps need a CLI newer than 0.0.5.
With 0.0.5 and earlier, send each fixture with
`dh trigger --dev github custom-job-qa -H 'x-github-event: workflow_job' -H 'x-github-delivery: <new UUID>'`.

A project fixture or scenario with a built-in one's name, such as
`ci-rerun.json`, is refused rather than skipped. Rename it.

Before each local send, the CLI saves an entry in `unconfirmed`. It removes
that entry when it saves the result. If a process stops between those
writes, the handler may already have acted. Check the effect in the app
before replaying, even if you see an earlier success.

Local history keeps the last 50 results and 50 unconfirmed entries for each of 100 deliveries per
directory. Active replays and repeats keep their records until they finish,
so the count can temporarily exceed 100. Original bodies and supplied headers are stored on disk
under the CLI configuration directory in `development/`. Use synthetic
data. `dh dev --stop` deselects every target and retains the files. It
also clears a damaged session. While a
session is active, `dh trigger` uses it even with a configured API key.
If you also set `--environment`, `--api-url` or their environment variables,
choose a mode before sending. Use `--dev` to keep the event on this machine.
Use `--hosted -e <environment>` to send through the configured API.
For a locally running Durablehooks stack, unset `DURABLEHOOKS_API_URL`
and omit `--api-url` before using `--local`. You can leave both in place
with `--dev`. Other managed commands keep their usual API target.

## Receive real webhooks

[Sign in or create an account](/app/sign-up). During the preview, signing
up may require an invitation.
Open **Get started** in the [dashboard](/app) and choose **On my machine**.
Or [sign in with the CLI](/docs/cli) and open the same local environment
from your terminal. A local environment receives events through Durablehooks
and forwards them to `dh listen`. The offline `dh dev` commands above don't
require a managed account.

For [Polar or GitHub](/docs/cli#provider-connections), use the built-in
setup. For a provider you register yourself, choose a matching
[signature check](/docs/verifying-signatures#providers). Here the sender
uses Standard Webhooks and your app is running on port 3000.
If `dh connect --help` lacks `--verify`, choose **Other provider** in the
dashboard to set up verification.

```bash
dh login
export ENV_ID="$(dh environments local --id)"
dh connect custom --source analytics --verify standard-webhooks --destination analytics-app --listen --url http://127.0.0.1:3000/hook -e "$ENV_ID"
```

Copy the returned URL into your provider's sandbox. The route requires
valid signatures from the moment you create it. Events are held until
you set the provider's signing secret at the hidden prompt.

```bash
dh secrets set analytics -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

Keep the listener running. In the terminal where you start the handler,
use the same environment ID and load the **destination signing secret**
for Standard Webhooks. This also works if the listener was running before
you added the destination.

```bash
export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination analytics-app -e "$ENV_ID")"
```

Keep keys out of logs and chat. This secret shows a delivery came from
Durablehooks. A Stripe handler that uses the Stripe SDK checks
`Stripe-Signature` with the Stripe endpoint's signing secret, for example
in `STRIPE_WEBHOOK_SECRET`. Use either check, or both.

Send a sandbox event from the provider. In **Webhooks**, look for
**Verified** and open the timeline to check the response. The source's
page shows the same response under **Last from**. To test a saved
fixture from a second terminal, use the same local environment.

```bash
export ENV_ID="$(dh environments local --id)"
dh trigger analytics --hosted -e "$ENV_ID" --data @.durablehooks/fixtures/analytics/signup.json --wait --json
```

Managed tests reach every connected destination and can cause real changes.
For a [custom HMAC, token or basic authentication](/docs/verifying-signatures#a-sender-of-your-own),
configure the check in your routing file first. Without a check your app
must authenticate the sender itself. A destination signature proves delivery
from Durablehooks alone.

The dashboard shows the same request. On its timeline, **Copy for agent**
copies IDs, states and a read-only summary command. After a failed
delivery it adds the steps below: capture, fill the placeholders with
synthetic values, reproduce with `dh dev --as` and `dh trigger --dev`, see
the same failure before fixing it, then replay and read the result again.
It asks you before it reads a response, saves the body or replays. It
never includes names, URLs, headers or bodies. Use a separate
environment and an HTTPS destination for production retries.

## Reproduce a managed request locally

For a JSON request from the analytics source, copy the request ID from
its timeline and run the following in your project.

```bash
dh fixtures capture <request-id> -e "$ENV_ID" --name regression
```

Only the masked body goes into `.durablehooks/fixtures/analytics/regression.json`.
Strings become `"[redacted]"` and numbers `0`. Headers, the event type
and the sender's values never reach the file or the output. Review keys and
booleans for private data, then replace placeholders and the numbers your
handler reads with synthetic values. Restore the original event type, not
a built-in example, which would run another code path. A fixture can't take
a built-in event's name.

The capture says how the original request was checked and suggests the
`dh dev` command that signs local sends the same way. With `--json` it
adds `verification`, `checkedAs`, `placeholders` and `hints`. CLI 0.0.3
saves the same masked file and prints only its path. Check the request's
verification in its timeline instead.

```bash
dh dev analytics --as standard-webhooks --to localhost:3000/hook
dh trigger analytics regression --dev
```

| Original check                           | What the capture suggests                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A preset, such as Stripe                 | `dh dev <source> --as <preset>`, or `--as standard-webhooks` if your handler checks the destination signature       |
| A custom HMAC, token or basic check      | Sign with the sender's own helper and a synthetic secret, or `--as standard-webhooks` for the destination signature |
| Not checked, or a scheme dh doesn't know | Select the signing your handler checks. dh never infers it from the source's name                                   |

Keep verification enabled where your handler expects it. For a generic
handler that expects no signature, select it with `dh dev analytics --to localhost:8080/hook`.
Review the original request using the printed timeline command. A captured
request may have succeeded or had no destination. Check the expected result
in your handler. When investigating a failure, reproduce it before testing the fix.

GitHub, GitLab and Shopify name events in headers. Supply a synthetic value
with `-H`. For example, after capturing a GitHub request as `run-failed` from
a source named `hooks`, review the masked file, set `action` to `completed`
and fill in synthetic workflow run fields. Adapt the address and event to your handler.

```bash
dh dev hooks --as github --to localhost:8080/hook
dh trigger hooks run-failed --dev -H 'x-github-event: workflow_run'
```

With `dh mcp --dev`, pass `{"source":"hooks","event":"run-failed","githubEvent":"workflow_run"}`
to `trigger_event`. In a project scenario use `{"fixture":"run-failed","githubEvent":"workflow_run"}`.
Each GitHub step gets a distinct delivery ID, even when the same event appears twice.
Repeats and replays keep the original ID. Capture never sends the fixture automatically.

A local send whose body still has `"[redacted]"` values adds a `warning` to
its result, in the terminal, in `--json` and in the MCP tools. After a 2xx it
offers no next test until you restore the body. A failure keeps its status,
exit code and next command, and the warning says the placeholders may be the
cause. A `--fault` test isn't warned, because placeholders don't change the
signature check. Only strings are detected, since a real body can contain 0.

## Your local environment

Choose **On my machine** in **Get started**, or open **local** under
**Linked from a machine** in the environment menu. You have one local
environment per workspace. The first visit creates it.

It is an ordinary environment in every other way: it has its own ingest
address, routing, keys, requests and deliveries, and every member of the
workspace can open it. Other members' local environments are listed below
yours, each with its owner's name.

## Connecting your machine

Choose the sender in **Get started** and use your local app's address,
such as `http://localhost:3000/webhooks`. On your local environment, the
CLI forwards deliveries to your machine. The same applies to destinations
added through **Connections**. In **Get started**, the commands appear
beside the field for your handler's URL.

:::Steps

### Sign dh in

`dh login --api-url <address>` opens the dashboard in your browser to
approve the sign-in.

### Point dh at this environment

`dh use <slug>` makes it the environment commands act on.

### Start listening

Run `dh listen` and leave it running.

:::

Once your machine is connected, send a sandbox event. Open **Webhooks**
to check the signature and the response from your app.

In a config file, a destination marked `via: "listen"` is sent through
your machine in the same way; one without it is refused for `localhost`,
since the cloud sends only to public addresses
([Routing](/docs/routing#destinations)).

When it starts, `dh listen` prints each destination it sends to with the
command that reveals its signing secret. Load it in your app as
`DURABLEHOOKS_SIGNING_SECRET` to
[check each delivery](/docs/signed-deliveries#checking-it-in-your-app),
for example
`export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination app -e "$ENV_ID")"`.
The signing secret stays hidden, and addresses print without a user
name, password, query or fragment. Add `--show-secrets` to print the
signing secret as well. The reveal and replay commands it prints name the
environment and API it is listening to, so they still work after `dh use`
in another terminal. CLI 0.0.3 to 0.0.5 print signing secrets and full
addresses by default: until a newer CLI is published, add `--json` before
sharing the output and remove tokens from the addresses
([CLI reference](/docs/cli#listening-on-your-machine)).
For a source that [verifies](/docs/verifying-signatures) as Stripe, it
also says that deliveries carry a fresh `Stripe-Signature` for your Stripe
secret, so your app's own Stripe check passes too. Each delivery's line
ends with `verified` when its webhook was.

When `dh listen` connects, the bar across the top says the machine's name
and **online** at once.

:::Callout{tone="note" title="Deliveries wait an hour for your machine"}
A delivery for your machine waits up to an hour for it to connect, then
fails. It is attempted once and not retried: replay it when your app is
ready. After a failure, `dh listen` prints the replay command for that
environment. See [Deliveries](/docs/deliveries#replay).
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
