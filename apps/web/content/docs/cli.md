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

[dh init](/docs/cli/init)

### Run an isolated example

`dh sandbox receive`, `replay`, `publish` and `status` use your temporary inbox on the selected API, creating one if needed. Use `--json` for results without payloads. Run `dh sandbox pair` interactively to open the same workspace in a browser. Keep the code private.

`dh sandbox check --json` uses a new one-hour sandbox on the selected API. It uses fixed synthetic data and example destinations. It leaves your saved inbox alone. Check `dh sandbox --help` for availability. See [test with a coding agent](/docs/guides/agents#reproduce-a-failure-before-editing-code).

## Signing in

[dh login](/docs/cli/login)

## Development and delivery results

[dh dev](/docs/cli/dev)

## Connect your provider

[dh connect](/docs/cli/connect)

## Saved views and workspace commands

[Saved views](/docs/cli/views)

## Choosing where commands go

[Target selection](/docs/cli/targets)

## Routing

[dh apply](/docs/cli/apply)

### Review a change before applying it

[Preview the change](/docs/cli/apply#review-a-change-before-applying-it)

### Apply directly

[Apply the configuration](/docs/cli/apply#apply-directly)

## Provider connections

[Provider connections](/docs/cli/providers)

### MCP server

[Connect hosted MCP with OAuth](/docs/cli/providers#hosted-mcp) · [Set up the MCP server](/docs/cli/providers#mcp-server)

## Capturing webhooks

[dh inbox](/docs/cli/inbox)

## Publish a customer event

[dh publish](/docs/cli/publish)

## Sending a test webhook

[dh send](/docs/cli/send)

## Watching and reading

[dh requests](/docs/cli/requests)

## Issues

[dh issues](/docs/cli/issues)

## Alerts

[dh alerts](/docs/cli/alerts)

## Listening on your machine

[dh listen](/docs/cli/listen)

## Replaying

[Replay and cancellation](/docs/cli/replay)

## Verifying signatures

[dh trigger and dh requests verify](/docs/cli/trigger)

## Secrets

[dh secrets](/docs/cli/secrets)

## Workspaces, environments and keys

[Workspace commands](/docs/cli/workspaces)

## Updates

[CLI updates](/docs/cli/update)
