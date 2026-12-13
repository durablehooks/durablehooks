---
title: CLI
description: Install dh and look up commands for local tests, routing and delivery.
---

[Try a local event](/docs/local-development) · [Receive](#start-without-an-account) · [Send](#publish-a-customer-event) · [Replay](#replaying) · [Use an agent](/docs/guides/agents)

Run `dh <command> --help` for flags. Use `--json` for structured output on stdout. Commands that change state identify their target on stderr.

## Install the CLI

With Node.js 22.18 or later, install `dh` from npm.

```bash
npm install -g durablehooks
```

To try the demo first, run `npx durablehooks@latest demo`. No account or
global installation is required.

`dh demo` starts a temporary local handler, delivers a signed Polar event,
replays it after a failure and checks duplicate and tampered requests. The
handler uses a temporary directory and closes after the checks. It needs
no account and leaves your project's `dh dev` session alone.

`dh demo --json` returns `ok`, the source, event, temporary handler URL,
steps, notifications and suggested commands. Each step has a delivery ID,
HTTP status and handler outcome. The demo removes its history when it ends,
so these IDs can't be used with `dh inspect`. A failed check exits with 1.
[Try it with your own app](/docs/local-development#test-a-handler-without-an-account).

## Start without an account

Run `npx durablehooks init` and choose **Receive webhooks** or **Send webhooks**.
With no terminal, the default is Receive. You can also choose explicitly.

```bash
npx durablehooks init receive
npx durablehooks inbox --guest
```

Paste the URL into your provider’s test settings, send a test event and run
the second command to inspect the payload. The URL accepts up to 20 UTF-8
POST bodies of 32 KiB each over one hour. Anyone with the URL can post.
Keep real customer data out of test events. The inbox captures only, with
no signature checks, forwarding or replay.

The CLI saves a private reader key in its credentials file. Repeat
`init receive` on the same API to see the URL again. After expiry it creates
a new inbox. `init receive --json` returns the URL, expiry in epoch milliseconds
and request count. `inbox --guest --json` includes the bodies. Keep that output
out of shared logs. Browser inboxes and CLI inboxes are separate.

To keep the same URL, sign in on the creating machine with `dh login`.
Before expiry, run `dh inbox --keep -e <environment-id>` against the same API.
This permanently binds the URL to that environment. Only future webhooks
enter Activity. Earlier test bodies become inaccessible and expire on their
original schedule. An API key cannot claim the URL.

```bash
npx durablehooks init send --recipient acme --url https://customer.example.com/events --event invoice.paid
```

This writes a new `durablehooks.config.ts` with one subscriber in your
current directory. It leaves existing files alone. No event is sent.
[Set up customer delivery](/docs/sending#add-a-subscriber) when you’re ready.
Use `dh subscribe` for an existing environment. Applying a config replaces
that environment’s routing.

## Signing in

```bash
dh login                           # sign in to Durablehooks
dh login --no-browser              # only print the address to open
dh whoami                          # who you are, and where commands go
dh logout                          # end the session
```

`dh login` shows a code and opens the dashboard, where you sign in and
approve it. Told nothing, `dh` goes to Durablehooks,
`https://api.durablehooks.com`; `dh login --api-url <api address>` signs
in to another deployment instead, and is remembered. Ctrl-C stops it waiting, stores nothing, and exits with 0. A
session lasts 30 days from the last day it was used. A program uses an
[API key](/docs/api-keys) instead.

Sessions are kept in `credentials.json`, in `$DURABLEHOOKS_CONFIG_DIR`, else
`$XDG_CONFIG_HOME/durablehooks`, else `~/.config/durablehooks`. A file `dh`
cannot read, such as one a newer `dh` wrote, is never written over: commands
work as if signed out, and signing in fails, saying where the file is.

With `--json`, each prints one object:

| Command     | Prints                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `dh whoami` | `principal`, who the API takes you for, as the API answers it; `apiUrl`, where commands go; `environmentId`, or `null` when none is chosen |
| `dh login`  | `apiUrl`; `signedIn`, `false` when the API has sign-in off; `email`; `environment`, the one selected, or `null`                            |
| `dh logout` | `apiUrl`, the API it signed out of; `signedOut`, `false` with no session; `endedOnApi`, whether the API ended the session too              |

## Development and delivery results

Follow [Local development](/docs/local-development) for `dh dev`,
`events`, `example`, `trigger`, `scenario`, `inspect`, `replay`,
`fixtures save` and `fixtures capture`. These use a project directory for local simulation.
Run `dh mcp --dev` in the same directory for the local MCP tools.
Select a handler with `dh dev` first. Agents can list the selected handlers
with `list_targets`, list events, read examples, trigger, run scenarios,
inspect and replay. A local tool cannot add or change a handler, and never
returns a key, a header value or the handler's response body. CLI 0.0.3
has no `list_targets`.

`dh fixtures capture <request-id>` reads an existing managed request, so
it needs a session or API key for that request's environment, and the
request must still be kept. It masks the body on this machine, then writes
the fixture. Review the JSON keys and replace masked strings and zeroes with
synthetic values. Run `dh doctor --dev` to check the local signing setup, then
`dh fixtures test <source> <name>` to exercise that file against the selected
loopback handler. It refuses remaining `[redacted]` strings and exits nonzero
on rejection. Check the expected side effect in your app too.

`--response` on `dh trigger --dev` or `dh replay` comes with a new send,
so your handler runs its side effects again. The answer is not stored and
cannot be read later. The CLI hides the header values it sent and the
development key as raw text, JSON-escaped and URL-encoded. Other
encodings, such as base64, and anything else your handler returns can
still show. In the terminal, a failure's `Sent headers` line names the
headers the CLI set for the last attempt only. It does not prove they
reached the handler.

CLI 0.0.3 keeps one local target. It reads a session with several as
invalid, and `dh dev <source>` there keeps only that source. Keys and
history stay.

## Connect your provider

Choose a test environment and check it with `dh whoami`. For Stripe, use
the provider name to require a Stripe signature on every request. If
`dh connect --help` doesn't list Stripe, use **Get started** in the
[dashboard](/app) until you update the CLI.

```bash
dh whoami
dh connect stripe --destination billing --url https://example.com/billing
```

Register the returned URL with Stripe in a sandbox. Durablehooks holds
incoming webhooks until you enter the endpoint's signing secret in the
terminal. Replace the example URL with your own handler before connecting.

```bash
dh secrets set stripe
```

Send a test event to your connected app, then open its timeline.

```bash
dh trigger stripe invoice.paid --hosted --wait --json
dh timeline <request-id> --summary --json
dh attempt <delivery-id> <attempt-id>
dh deliveries count --status failed
dh deliveries get <delivery-id> --json
```

Tests reach the source's real destinations. After fixing a failed delivery,
confirm the endpoint and check for side effects before running
`dh deliveries replay <delivery-id> --json`.

Use `--source` to name a second source from the same provider. Use
`--destination` to name a different endpoint. Omit `--url` and `--listen`
to reuse a destination by name.

For another sender, choose a [signing method](/docs/verifying-signatures#providers).

```bash
dh connect custom --source analytics --verify standard-webhooks --destination events --url https://example.com/events
```

The route and its check take effect together. An existing source must
already enforce that method. Use `--verify none` only if your app
authenticates requests or the source already has its own check. This adds
no check and leaves existing checks in place.

`dh trigger --wait` observes the first attempt on each new delivery for
up to 12 seconds per delivery. The command exits 1 when there are no
destinations, a wait expires or a destination has yet to succeed.
Managed retries can continue. A held request reports the verification
result instead.

Managed replay confirms the service accepted the request. `dh deliveries
replay` says the delivery is pending, which attempt comes next and what
the attempt before the replay got. It then prints the `dh deliveries get`
command that shows the new result in the same environment. With `--json`
it returns the reopened delivery, whose `responseStatus` is still the
previous attempt's. CLI 0.0.3 prints that reopened delivery as one line,
so `pending` beside the previous status. The MCP tool `replay_delivery`
returns `accepted` and `deliveryId`.
With a delivery ID, use `get_delivery` for the current status, attempt count
and latest recorded outcome. To see individual attempts, run
`dh deliveries get <delivery-id>` or pass the `requestId` returned by
`get_delivery` or `list_deliveries` to `get_timeline`. Confirm the effect
in your handler before replaying again.

Read a full timeline or attempt privately,
as it can include URLs and response data.

`dh attempt` shows the response's status, headers and body as text. JSON
is laid out and a long body is cut. A body that is not text is described
by its size. `--json` keeps the API's encoding, with the body in base64.
The text view hides header values that look like credentials, and the
URL's user name, password and query values, including in a `Location`
header. It also replaces characters a terminal would act on or reorder.
CLI 0.0.3 prints the API's JSON answer instead.

## Saved views and workspace commands

```bash
dh views create deliveries "Failures" --search 'status=failed'
dh views list
dh views update <view-id> --name "Recent failures" --search 'status=failed&since=24h'
dh views remove <view-id>
dh invitations list
dh invitations invite teammate@example.com --role member
dh invitations get <invitation-id>
dh invitations resend <invitation-id>
dh invitations revoke <invitation-id>
dh invitations accept <invitation-id>
dh invitations decline <invitation-id>
dh usage --json
dh billing portal
dh billing checkout pro
```

Use `--workspace` to specify a workspace for usage, billing and invitation
management. Keep billing links private. `dh billing change <plan>` requires
`--workspace` and confirmation in an interactive terminal because upgrades can charge immediately. Agents can request a checkout or portal link for the owner to review.

## Choosing where commands go

```bash
dh use                  # choose an environment from a list
dh use staging          # by name, slug or identifier
```

| Flag                  | Variable                   | What it says                                                                      |
| --------------------- | -------------------------- | --------------------------------------------------------------------------------- |
| `--api-url`           | `DURABLEHOOKS_API_URL`     | The API. Defaults to the one `dh login` signed in to, else Durablehooks.          |
| `-e`, `--environment` | `DURABLEHOOKS_ENVIRONMENT` | The environment's ID (`env_...`). Defaults to a key's own, else the one selected. |
| `--api-key`           | `DURABLEHOOKS_API_KEY`     | An API key to use instead of your session.                                        |
| `--local`             |                            | Go to the stack running on this machine, for one command.                         |
| `--json`              |                            | Print the result as JSON.                                                         |

`-e` takes only an ID; `dh use` takes a name, slug or ID. With `--json`,
`dh use` prints `apiUrl`, `environmentId` and `environment`, the one
selected (`null` for the local stack).

With no flag, commands go to the API `dh login` signed in to, else to
Durablehooks itself. `dh use local` goes to the stack on this machine until
`dh use` names an environment again, keeping your session to go back to.
`localhost`, `127.0.0.1` and `[::1]` on its port are all that same stack.
To develop against your own app, use your
[local environment](/docs/local-development) and `dh listen` instead.

## Routing

### Review a change before applying it

Run these commands from a trusted project. Loading a TypeScript config runs
its code. Review the deployed URLs in the file and the target in the preview.

```bash
dh apply -e <environment-id> --preview
dh apply -e <environment-id> --confirm <code>
dh doctor -e <environment-id>
```

The preview reads the current routing without writing. It hides destination
paths and reports missing source secrets by name. Set them on the same API
with `dh secrets set <source> -e <environment-id> --from-env <variable>`.
Keep local signing keys on your machine. Preview again after setting secrets.

Both `dh apply --confirm <code> --json` and direct `dh apply --json` return
the full applied routing, including destination URLs. Keep that output out
of shared logs. Use `--preview --json` for the redacted plan.

Use the confirmation code only after reviewing the changes. Keep the same
API, environment, file and flags. A change to routing invalidates the code.
For self-hosting, update both the API and environment service before using
confirmation. An older service rejects the reviewed request. If that happens,
upgrade and preview again. Avoid retrying as a direct apply.
If removal requires `--force`, include it during preview too. An active
`dh dev` project requires confirmation for remote writes. Outside it, plain
`dh apply` writes immediately. The doctor checks access, destinations and
source verification without contacting your handlers.

### Apply directly

```bash
dh apply                     # apply durablehooks.config.ts
dh apply -c other.config.ts  # or another file
dh apply --force             # replace routing, removing what was added in the dashboard
dh routing                   # what is applied, each source's address, and how each verifies
```

`dh apply` checks the file before it sends it, a source's `verify`
included, and once it is applied warns on standard error of each source
that verifies with no secret (every webhook from it will be held, or
under report mode fail), with the command that sets one, and of each
source in report mode that has one (webhooks that fail verification are
delivered). It reads the sources for these once routing is applied; if
that read fails, it warns of nothing, so check with `dh secrets list`.

`dh apply` replaces routing whole, so it refuses a file that leaves out a
destination or connection added in the dashboard since the file was last
applied, and prints the lines to add to it. Add them and apply again, or
pass `--force` to remove them. See
[Routing](/docs/routing#when-the-config-file-is-behind) and
[Config file](/docs/config-file).

## Provider connections

`dh providers --json` lists the supported events, defaults and required
permissions. To prepare a verified source and register it yourself, run

```sh
dh connect polar --source sales --url https://example.com/billing
dh secrets set sales
dh trigger sales subscription.active
```

Between the first and second commands, add the URL and selected events
at the provider. Enter the endpoint signing secret at the hidden prompt.
The last command sends a signed example to your app.

To register a webhook, choose the hosted environment first. Check
`dh providers` for browser approval. Each command prints a private link
that expires in ten minutes. Open it in a browser signed in to the same
Durablehooks account, then approve webhook access at the provider.

```sh
dh connect polar --oauth --mode sandbox --url https://example.com/billing
dh connect github --oauth --repo owner/repo --event push --destination app
dh routing
```

For unattended setup, replace `--oauth` with `--register` and supply
`DURABLEHOOKS_POLAR_TOKEN` (organization token with `webhooks:write`) or
`DURABLEHOOKS_GITHUB_TOKEN` (repository webhooks read and write) through
your secret manager. Keep credentials out of command arguments.

Use `--mode production` for live Polar events. Repeat `--event` for each
event you want, or omit it for the defaults. The source defaults to the
provider name and the destination to `app`. Omit `--url` to reuse an existing
destination. Add `--listen` for a new destination reached through `dh listen`.
Use `--json` for the approval link and lifetime with `--oauth`, or the
endpoint, events, registration status and instructions otherwise.

### MCP server

For [sending webhooks](/docs/sending#with-a-coding-agent), discover subscribers with `list_subscriptions` and check outcomes with `list_outgoing_events`. Adding an endpoint requires `--allow-subscribe` and confirmation in `subscribe_endpoint`.

Start `dh mcp` as a stdio server in your MCP client. For example, after
`dh login` and `dh use`, a client that reads `mcpServers` can use

```json
{
  "mcpServers": {
    "durablehooks": { "command": "dh", "args": ["mcp"] }
  }
}
```

The server uses the selected environment at startup. For automation, pass
an environment-scoped `DURABLEHOOKS_API_KEY` to the process. Restart after
switching environments. Only grant access to a trusted client. Tools can
change routing and send events to real destinations.

1. Call `list_providers` and `list_connections` to see the environment,
   supported events, current routes and verification status.
2. Call `authorize_provider` with `provider`, `source`, `destination` and,
   for a new destination, `url`. Include `repository` for GitHub or `sandbox`
   for Polar. Open the returned link in your signed-in browser. For an API
   key, a member with environment access must review the destination and
   approve. Call `list_connections` again after approval.
   For manual setup use `connect_provider`, finish in the provider console
   and use `dh secrets set` in a terminal. For unattended registration set
   `register` to true with the provider token configured in the server
   process. Keep secrets out of chat.

   For a custom source, check `tools/list` **before connecting**. If
   `connect_custom` doesn't require `verify`, use **Get started** in the
   [dashboard](/app). CLI 0.0.3 drops this argument, so the hosted API
   refuses the request. With an updated CLI, pass a preset such as
   `"stripe"` and confirm the result includes
   the same `verify` value. Requests are held until the developer sets the
   secret in a terminal. Choose `"none"` only with approval to add no check.

3. Choose a test event from `list_connections`. Run `test_connection` with
   `source` and `event`, then `get_delivery` with a returned `deliveryId`.

For a custom body, start `dh mcp --allow-custom-test` and pass `confirmed: true` to `test_custom` after reviewing the destinations. The service signs tests with the source secret. Read outcomes with `list_deliveries`
and `get_delivery`. For a request ID, `get_timeline` returns the same summary as
`dh timeline <request-id> --summary --json`. It includes response codes,
durations and the count of any omitted attempts, without URLs, headers
or payloads. Managed replay requires starting the server with
`dh mcp --allow-replay` and confirming the action in `replay_delivery`.
A replay can repeat external side effects.

Each flag grants the connected client that capability for the server's
lifetime. The client supplies `confirmed: true` itself. Anyone who needs to
approve each action separately should leave these flags off, check the
current routing and run individual commands in their terminal. Routes can
change between review and dispatch.

## Capturing webhooks

```bash
dh inbox          # a URL to send webhooks to, before anything is set up
dh inbox --json   # { url, source, environmentId, routingVersion, mode: "capture" }
```

`dh inbox` prints the environment's capture URL, the same one
**Activity** shows: the ingest address with a source routing does not use
yet (`inbox`, else `inbox-2`, and so on). It only reads; it changes
nothing. What is sent there is kept and listed, not forwarded or verified,
until you connect the source: standard error says so, and points to
`dh connect --help` rather than a command to paste, since a pasted one
would not carry the environment `dh inbox` was given. If `dh --help` does not list `inbox`, copy the URL from the
dashboard instead.

## Publish a customer event

`dh subscribe acme https://example.com/events --event invoice.paid` adds
`acme.main` without replacing other routes. Repeat `--event` for more
types. Use `--name billing` for a separate endpoint.

`dh publish invoice.paid --to acme --id inv_42 -d @event.json --json`
returns the event's request ID, duplicate flag and delivery IDs. Use
`dh requests list --origin outgoing` and `dh requests deliveries <request-id>`.
[Set up subscribers](/docs/sending) before publishing. The managed MCP
server lists subscriptions without URLs. Real sends require both
`dh mcp --allow-publish` and `confirmed: true` on `publish_event`.

## Sending a test webhook

:::CodeGroup

```bash [Test event]
dh send stripe
```

```bash [Body and headers]
dh send stripe -d '{"type":"payment_intent.succeeded"}' \
  -H 'stripe-signature: t=1,v1=abc'
```

```bash [From a file]
dh send github -d @push.json   # -d - reads standard input
```

:::

`dh send` posts to the environment's ingest address as a provider would.
With no `-d`, the body is a small JSON test event. The body is sent as
`application/json` unless a `-H` sets `content-type`. `dh` asks the API
where its ingest is, so there is no address to give.

It prints the request and its deliveries as rows (`Received    req_...
verified (stripe)`, then `Deliveries  dlv_...`). For a source that
verifies, that is the verdict; a webhook ingest held (`401`) is printed
as `Held`, with the reason and the command that checks it again, and
exits with 1. To send one signed with the source's own secret, use
[`dh trigger`](#verifying-signatures).

## Watching and reading

```bash
dh tail                                 # each request, delivery and issue, until Ctrl-C
dh tail --json                          # one event per line, for a script

dh requests list                        # newest first, 50 at a time
dh requests list --source stripe --since 24h
dh requests list --source stripe --origin sender --verification verified --limit 1
dh requests list --origin test          # generated test events only
dh requests list --deliveries failed    # or pending, or none
dh requests list --verification failed  # or verified, or none (not checked)
dh requests list --field data.object.amount  # a field of each JSON body, up to three
dh requests list --search 'type:invoice.paid acme'  # every term must match
dh requests get req_01...               # its check step by step, headers and body
dh requests deliveries req_01...        # its deliveries and their attempts

dh deliveries list --status failed      # or pending, delivered, cancelled
dh deliveries list --destination app
dh deliveries get dlv_01...

dh activity --window 24h                # counts over 1h, 24h or 7d, held webhooks among them
```

`dh tail` follows the environment live, from the moment it starts: what
arrived before is what `dh requests list` is for. It prints a line for each
request as it arrives (ending `verified`, or `held:` and why, for a source
that verifies), for each held webhook checked again, for each attempt that failed and will be retried,
with the time of the next one, and when each delivery settles, whoever sent
it, `dh listen` included, or is cancelled, and as each issue opens and is resolved. If its connection drops, it connects again and
carries on where it left off; if it was away too long to catch up, it says
so. When more happens than it can print as it happens, it says it is
running behind, and skips ahead if it falls too far. It ends on Ctrl-C with exit code 0. An environment can be followed
by up to 32 at once; one more stops at the start, saying so.

`dh tail --json` prints one JSON object per line, named by its `_tag`:
`Received` (the request, as `request`), `CheckedAgain`, `Retrying`,
`Settled`, `IssueOpened`, `IssueResolved` and `DeliveryCancelled`. Skip a
`_tag` you do not know: a newer `dh` may add one. `Retrying` (an attempt
failed and another is scheduled) and `Settled` (an attempt delivered it,
or it failed for good) carry the delivery as that attempt left it, as
`delivery`:

| Field            | What it is                                                      |
| ---------------- | --------------------------------------------------------------- |
| `id`             | The delivery (`dlv_...`)                                        |
| `requestId`      | Its request (`req_...`)                                         |
| `destination`    | The destination's name                                          |
| `url`            | Where this attempt was sent                                     |
| `status`         | `pending` for `Retrying`; `delivered` or `failed` for `Settled` |
| `responseStatus` | The HTTP status the attempt got, or `null` if none came back    |
| `attemptCount`   | This attempt's number: 1 for the first                          |
| `nextAttemptAt`  | When the next attempt is, for `Retrying`; otherwise `null`      |
| `at`             | When the attempt was recorded                                   |

Read anything else about a delivery with `dh deliveries get <id> --json`.

A request that says what it is about has its event type after its content
type (`invoice.paid`, `push`: see
[Inspecting requests](/docs/inspecting#event-type)), in `dh requests list`
and `dh tail` alike. `--field` adds the value at a path
into each JSON body to the end of its line, as `data.object.amount=1200`
or `data.object.currency=usd` (text without its quotes, an object or a
list as JSON, `null` for null), or `data.object.amount=-` where the body
has nothing there; repeat it for up to three. A value is shown up to 200
characters, then cut with `…`. `--json` gives each value as JSON text
(`"usd"`), and `null` where the body has nothing there; a value that was
cut is no longer JSON, so check for the `…` before parsing one.

`--search` lists only the requests whose body and headers match every
term of a search, in the same words as the dashboard's (see
[Searching bodies and headers](/docs/inspecting#searching-bodies-and-headers)):
`path:value` for a field of the JSON body, `header.name:value` for a
header, and words or `"quoted text"` anywhere. Quote the whole search for
your shell. A search it cannot read is refused before anything is asked,
naming the term. A call searches the newest 2,000 requests at most; when
it stops before the oldest, it ends with how many it searched and the
`--before` that goes on from there, even when nothing matched. With
`--json` the page is the API's, with `searched` (`rows`, and `until`,
`null` once the oldest was reached).

A list shows up to 100 with `--limit`, and the next page with `--before`
and the last id shown. `--since` takes `90m`, `24h`, `7d` and the like.
`dh requests ls` and `dh deliveries ls` are the same as `list`.

## Issues

```bash
dh issues list                          # every issue, newest first, 50 at a time
dh issues list --state live             # open and acknowledged; or open, acknowledged, resolved
dh issues get iss_01...                 # its last failure, who acknowledged it, what resolved it
dh issues ack iss_01...                 # acknowledge it: it still resolves on its own
dh issues resolve iss_01...             # resolve it by hand, for good
```

An issue is a destination's failures of one kind, grouped (see
[Issues](/docs/issues)). Each line of `dh issues list` is its id, state,
destination, kind (`503`, `timed out`, `could not connect`), how many
attempts failed and deliveries were affected, and when it was last seen.
Acknowledging one already acknowledged or resolved, or resolving one
already resolved, answers it as it is. `dh tail` prints a line as an issue
opens (`!!`) and is resolved (`ok`). With `--json`, each command prints the
API's answer; a list also says how many issues are live (`live`).
`dh issues ls` is the same as `list`.

## Alerts

```bash
dh alerts get                                  # who is told: mail, and the webhook by its host and last four
dh alerts set --mail on                        # mail the workspace's members; --mail off to stop
printf %s "$SLACK_WEBHOOK_URL" | dh alerts set --webhook-url   # set the webhook, read from standard input
dh alerts set --webhook-url                    # at a terminal: asked for, without echo
dh alerts set --webhook-url --from-env SLACK_WEBHOOK_URL   # in CI: read from that variable
dh alerts remove-webhook                       # stop posting alerts to the webhook
dh alerts test                                 # send a test alert to everyone who is told
```

Alerts tell people when an issue opens and when it is resolved (see
[Alerts](/docs/issues#alerts)). `--webhook-url` takes no value: the address is a
secret (a Slack incoming webhook's is what lets anyone post to the
channel), so it is never typed on the command line, and never printed
back: `dh alerts get` shows its host and last four characters. It can be
given with `--mail` in one `set`. Mail is offered only where the
service sends mail and there are members to mail. With `--json`, each
command prints the API's answer.

## Listening on your machine

```bash
dh listen                       # send this environment's via: "listen" deliveries from here
dh listen --name desk           # what to call this machine (or DURABLEHOOKS_MACHINE)
dh listen --allow-host api.test # also send to this host, not only to this machine
dh listener                     # which machine is listening, and whether it is online
```

`dh listen` holds a connection to the environment and sends each delivery
whose destination says `via: "listen"` to its URL, from this machine, then
reports what came of it. It sends only to this machine (`localhost`,
`127.0.0.0/8`, `[::1]`) unless told `--allow-host`. It runs until Ctrl-C,
and connects again if its connection drops. One machine listens to an
environment at a time: a second `dh listen` takes over, and the first
stops, saying which machine took over. On a stack running with sign-in
off, add `--local`. See [Developing on your machine](/docs/local-development).

If a connection drops, `dh listen` resends any results that went
unacknowledged. If another attempt has taken over, the CLI warns you and
discards the late result. An older CLI may ask you to update before it
can take a replay. Update `dh` and start `dh listen` again. The delivery
stays pending until a listener takes it or its one-hour wait ends.

Once listening, it prints on standard error the signing secret of each
destination it sends to, and for each source connected to one that
verifies, what its deliveries carry; with `--json` it prints the command
that reveals the secret instead. Each delivery's line ends with `verified`
or `failed verification` when its webhook was checked.

## Replaying

```bash
dh deliveries replay dlv_01...          # one delivery, whatever became of it
dh deliveries replay --failed           # every failed delivery
dh deliveries replay --failed --destination app --since 24h
dh deliveries cancel dlv_01...          # a pending delivery, never attempted again
dh requests replay req_01...            # to every destination its source goes to now
dh requests replay req_01... --destination app
```

A replay is another attempt of the same delivery. See
[Deliveries](/docs/deliveries#replay). A held webhook is refused: it is
checked again with `dh requests verify` instead. `dh deliveries cancel`
refuses a delivery being sent at that moment, and one that is no longer
pending: see [Deliveries](/docs/deliveries#cancel).

## Verifying signatures

```bash
dh trigger stripe                                # list Stripe's test events
dh trigger stripe payment_intent.succeeded       # send one, signed with the source's secret
dh trigger stripe invoice.paid --fault stale     # one that fails its check on purpose
dh trigger internal --as stripe charge.refunded  # Stripe's events, for a source that does not verify as Stripe

dh requests verify req_01...                     # check one held webhook again
dh requests verify --failed                      # every held webhook, until none is left
dh requests verify --failed --source stripe

dh verify --as stripe --secret-env STRIPE_WEBHOOK_SECRET \
  -H "stripe-signature: t=...,v1=..." -d @event.json --at 2026-12-01T12:00:00Z
```

`dh trigger <source> [<event>]` sends a test event from a source: the
service signs it with the source's own secret, as its provider signs, and
receives it as any webhook, marked as a test. A source that verifies as
Stripe, GitHub, Polar or Shopify is offered that provider's events (`--list`
lists them, as does naming none); `--as` chooses whose events for any
other source; with neither, it sends a small sample. `--fault` is
`tampered`, `stale`, `unsigned` or `wrong-secret`. `-d` replaces the body
and `-H` adds headers, as `dh send` takes them. It says the verdict as
`dh send` does, and exits with 1 when the event was held and no fault was
asked for.

`dh requests verify` checks held webhooks again with the secrets their
source has now, and delivers each that passes. With an id it checks one
and says what came of it; with `--failed` (and `--source` to narrow it),
every held one, a hundred at a time, and then one line such as
`Checked 50 again: 50 verified and delivered`. Either exits with 1 while
anything it checked is still held.

`dh verify` runs the service's check on your machine, with no account and
nothing sent: `--as` the provider, the headers with `-H` and the body with
`-d` exactly as they arrived, `--at` when it arrived (now if left out),
and the secret from the variable `--secret-env` names, else asked for
without echo. It prints each step, and exits with 1 if the check fails.

## Secrets

```bash
dh secrets set stripe                        # asked for without echo
dh secrets set stripe --from-env STRIPE_WEBHOOK_SECRET
printf %s "$SECRET" | dh secrets set stripe -
dh secrets roll stripe --keep 24h            # a new one; the old accepted for a day
dh secrets remove stripe                     # or rm
dh secrets list                              # or ls

dh secrets reveal --destination app          # a destination's signing secret, alone
dh secrets roll --destination app --keep 7d  # a new one, printed; the old kept 7 days
```

A source's secret is the provider's, which its webhooks are checked with.
It is never an argument, so it never lands in your shell's history: it is
asked for without echo, read from standard input with `-`, or from the
variable `--from-env` names. Once set it is never shown again, only its
last four characters. `set` takes one for a source routing does not
verify yet, and says what to add to the config file; with `--keep`, set
also keeps the old secret accepted, as `roll` does.

A destination's signing secret is ours, which every delivery to it is
signed with, unless its sender sent `webhook-*` headers of its own that
are not a whole Standard Webhooks set (see
[Signed deliveries](/docs/signed-deliveries#what-a-delivery-carries)). `reveal`
and `roll --destination` print it alone on standard output, so
`$(dh secrets reveal --destination app)` is the secret and nothing else.

`--keep` takes a number and a unit of `s`, `m`, `h` or `d`, 7 days at
most. At most three secrets are accepted at once for one name. Without
`--keep`, `set` and `roll` leave the new secret the only one: every older
one stops being accepted at once, one an earlier `--keep` kept included.

## Workspaces, environments and keys

```bash
dh workspaces list
dh workspaces create "Acme Inc"
dh workspaces members
dh environments list
dh environments create staging
dh keys list
dh keys create "deploy pipeline"
dh keys revoke key_01...
```

`-w`, `--workspace` (or `DURABLEHOOKS_WORKSPACE`) takes the workspace's ID
when you are in more than one; `dh workspaces list` prints each one's.
`dh envs` is the same as `dh environments`, and `ls` as `list` for
workspaces, environments and keys. See [Environments and workspaces](/docs/environments) and
[API keys](/docs/api-keys).

## Updates

Once a day at most, `dh` says on standard error when a newer version is
out, before a command's own output:

```text
dh 0.0.2 is out (this is 0.0.1). Update: npm install -g durablehooks
```

It asks npm in the background and never holds a command up: what it
learns, a later command says. It never does in CI (`CI` set), or when
standard error is not a terminal, so scripts and `--json` output are
unchanged. Set `DURABLEHOOKS_NO_UPDATE_CHECK=1` to turn it off.
