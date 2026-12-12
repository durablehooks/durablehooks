# durablehooks

## 0.0.2

### Patch Changes

- c9ddbd0: Show the active environment and API on stderr after MCP changes and send complete Polar subscription examples with `dh trigger`.
- 0ad28ff: Develop webhooks locally with `dh dev`, project fixtures, scenarios and replay. Connect custom HTTP sources, wait for new test deliveries, inspect timelines and manage saved views, invitations and billing from the CLI. Use `dh mcp --dev` for local agent tools.

  Keep late `dh listen` results from settling a newer attempt. Older listeners can take each new delivery once. Update the CLI to take a replay. Managed MCP delivery summaries include the request ID for timeline lookups.

- 4125316: Discover Polar and GitHub with `dh providers` and approve webhook setup in a browser with `dh connect --oauth`. Run `dh mcp` to discover, connect and test sources over stdio.
