# durablehooks

## 0.0.8

### Patch Changes

- 4c30c00: Load workspaces and environments together in `dh login` and `dh use` to reduce requests on accounts with multiple workspaces.
- 89b6c63: Test webhook signatures and duplicate handling locally with the bundled `test-webhooks` skill. The new `test_webhook` tool in `dh mcp --dev` sends a signed pair and a tampered copy, leaving business effects for your app's tests to verify.
- 59e0d47: Make the CLI easier to find on npm by describing local webhook testing, signature verification and replay.
- 7f063d1: Run `dh inbox --pair` after `dh init receive` to open the same temporary inbox in the dashboard. The one-time code expires in five minutes and requires an interactive terminal.

## 0.0.7

### Patch Changes

- 790ea44: Publish typed customer events, add subscriptions and verify signed deliveries with `durablehooks/sdk`. Keep a temporary URL after login with `dh inbox --keep -e <environment-id>`. Run local regressions with `dh fixtures test`, check readiness with `dh doctor` and review routing with `dh apply --preview`. A project with an active local handler now requires confirmation before applying to a remote API.
- 969a648: Find outgoing events and failures with `list_outgoing_events` in `dh mcp`. Use `--allow-subscribe` and explicit confirmation to add a customer endpoint with `subscribe_endpoint`. Re-adding a removed subscriber now gives it a new signing key and keeps previous deliveries with the original endpoint.

## 0.0.6

### Patch Changes

- 86c74a3: Add `dh inbox`, which prints the environment's capture URL: the first of `inbox`, `inbox-2` and so on that routing gives no handler or signature check, the same one the dashboard's Webhooks screen offers. It only reads. `--json` adds the source, environment and routing version. On stderr it says the URL is capture only and points to `dh connect --help`, rather than a command that would not carry the environment it was given.
- 53046e3: Add customer destinations with `dh subscribe` or in your config and send signed events with `dh publish invoice.paid --to acme --id inv_42 -d @event.json`. Filter activity with `dh requests list --origin outgoing`.
- d4d58e1: Run `npx durablehooks init` to get a test URL without an account or set up customer webhooks in a local config file. Inspect incoming test requests with `dh inbox --guest`.

## 0.0.5

### Patch Changes

- c27497b: A local fault test that passed no longer suggests a rebuilt `dh trigger` as its control when the send had its own `--data`, `-H` or `--seed`, or when it is read back with `dh inspect`, `dh replay` or the `dh mcp --dev` tools. A rebuilt trigger could take another branch of the handler. The note now says to run the same trigger with only `--fault` removed. An unfaulted pass on such input says to add the fault or `--repeat 2` to the same trigger, without repeating any value.

  `dh inspect` no longer shows a faulted result that dh 0.0.3 saved as a pass because the handler answered 2xx as "Rejected as expected": it now shows the acceptance and `ok` is false. A failed `--repeat` is explained by the copy that failed, not by a later copy that passed. A failed local test no longer suggests `dh replay` when any attempt on that ID got a 2xx, such as a `--fault` the handler accepted or a repeat whose later copy passed, in the terminal, `--json` or the `dh mcp --dev` tools. The hint says the handler may already have acted. `dh replay` still sends it when you run it. The masked fixture warning now also catches a placeholder written with a JSON escape, and very deeply nested bodies no longer crash the check.

- c27497b: Correction to the 0.0.4 notes. `dh replay --response` and `dh trigger --dev --response` hide the header values dh sent and the development key as raw text, JSON-escaped and URL-encoded. Other encodings, such as base64, and anything else the handler returns can still show. Each is a new send, so the handler's side effects run again, and the answer is never stored. A failed result's `Sent headers` line names the headers dh set for the last attempt only, and does not prove they reached the handler. `dh fixtures capture` reads the existing managed request, so it needs access to that environment and the request must still be kept.

## 0.0.4

### Patch Changes

- 4fd58a6: `dh trigger --dev --fault` now passes when your handler rejects the faulted signature with 400, 401 or 403. Acceptance, redirects, missing routes, rate limits, server errors and connection failures still exit 1. The result shows the fault and a note on what the status proves. The same applies to `dh replay` and the `dh mcp --dev` tools.
- 4fd58a6: A local result no longer suggests replaying a delivery that passed: the next command is a new test, such as a bad signature or a stated duplicate, and only a failure suggests its replay, without `--response`. `dh demo` run with npx starts its next steps with installing dh.
- 4fd58a6: Failed local results from `dh trigger --dev`, `dh replay` and `dh inspect` now say what the status most likely means and name one next command instead of repeating `dh inspect`. Each attempt lists the names of the headers it sent, never their values, in the terminal and in `dh mcp --dev`. `dh replay --response` and `dh trigger --dev --response` show the start of the handler's text answer on your terminal only. It is bounded, has terminal controls and sent values removed, and is never saved, printed with `--json` or given to agents.
- 4fd58a6: `dh dev` keeps a local handler for each source, so `dh dev stripe --to localhost:3000/stripe` followed by `dh dev analytics --to localhost:3000/analytics` no longer replaces the first. `dh trigger`, `dh scenario`, `dh inspect`, `dh replay` and `dh mcp --dev` work across them by source, and a delivery still only replays to the address and signing scheme it was sent with. `dh dev` lists every target and whether its signing key is ready, `dh dev <source> --stop` deselects one, and `dh dev --stop` clears all of them, even from a damaged session. Run in a subdirectory, `dh dev` adds to the enclosing project. The local MCP server adds a read-only `list_targets` tool. Sessions from earlier versions keep working.
- 10bcfb6: Keep built-in provider examples when testing a handler that verifies the Durablehooks destination signature. For example, `dh dev github --as standard-webhooks --to localhost:3000/webhooks` works with `dh trigger github push --dev`.
- 4fd58a6: `dh fixtures capture` says how the original request was checked and how to sign local sends the same way, such as `dh dev billing --as stripe`. A custom check is signed with the sender's own helper and verification stays on. It reminds you to restore placeholders, masked numbers and the original event type, and keeps the capture's API in the `dh timeline` command. It refuses a built-in event's name and never repeats the sender's values or infers a scheme from the source's name. A local send whose body still has `"[redacted]"` placeholders adds a `warning` in the terminal, `--json` and the MCP tools. Status and exit codes are unchanged.
- 4fd58a6: `dh attempt <delivery> <attempt>` now shows the response as text: its status, headers and body, with JSON laid out and long bodies cut. A body that is not text is described by its size. Header values that look like credentials, the user name, password and query values of the URL and a `Location` header, and characters a terminal would act on or reorder are not shown. `--json` is unchanged and keeps the body in base64.

  `dh deliveries replay <delivery>` now says the replay was accepted, that the delivery is pending and which attempt comes next. It reports the earlier attempt's status, such as a 500, as the result from before the replay. It then prints the `dh deliveries get` command that shows the new result in the same environment. `dh requests replay` reads the same way. `--json` output is unchanged.

- 10bcfb6: Connect a signed endpoint with `dh connect stripe --url <url>`. Incoming webhooks are held until you set the endpoint secret with `dh secrets set stripe`. An existing source must already enforce the chosen signing method.

  For custom senders, `dh connect custom` now requires `--verify <preset>` and MCP `connect_custom` requires `verify`. Select `none` only to add no check, for example when your app authenticates the sender. Existing checks stay in place.

  If you have CLI 0.0.3 or earlier, use Get started in the dashboard until you upgrade the CLI and restart your MCP client. The managed service refuses older custom connections because they cannot request a signature check.

  If you call the connections API directly, send `{ "target": { "source": "billing", "destination": "app", "url": "https://example.com/webhooks" }, "verify": "stripe" }`. The previous flat payload is refused. Update self-hosted deployments and the CLI together.

  `dh requests list --origin sender` leaves out test events generated by Durablehooks, and `--origin test` lists only those. The filter applies before pagination. Origin does not mean the signature passed: add `--verification verified`, as in `dh requests list --source stripe --origin sender --verification verified --limit 1`.

## 0.0.3

### Patch Changes

- b0ad249: Run `dh demo` to try a signed Polar webhook on a temporary local handler. Watch a failed delivery recover on replay, see the app ignore a duplicate and check that it rejects a tampered event. No account or provider credentials required.

## 0.0.2

### Patch Changes

- c9ddbd0: Show the active environment and API on stderr after MCP changes and send complete Polar subscription examples with `dh trigger`.
- 0ad28ff: Develop webhooks locally with `dh dev`, project fixtures, scenarios and replay. Connect custom HTTP sources, wait for new test deliveries, inspect timelines and manage saved views, invitations and billing from the CLI. Use `dh mcp --dev` for local agent tools.

  Keep late `dh listen` results from settling a newer attempt. Older listeners can take each new delivery once. Update the CLI to take a replay. Managed MCP delivery summaries include the request ID for timeline lookups.

- 4125316: Discover Polar and GitHub with `dh providers` and approve webhook setup in a browser with `dh connect --oauth`. Run `dh mcp` to discover, connect and test sources over stdio.
