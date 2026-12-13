---
title: Provider connections
description: Provider connections with the Durablehooks CLI.
---

`dh providers --json` lists the supported events, defaults and required
permissions. To prepare a verified source and register it yourself, run

```sh
dh connect polar --source sales --url https://example.com/billing
dh secrets set sales
dh trigger sales subscription.active --hosted
```

Between the first and second commands, add the URL and selected events
at the provider. Enter the endpoint signing secret at the hidden prompt.
The last command sends a signed example through the selected API, even
when the current directory contains a local development project.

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

## MCP server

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
