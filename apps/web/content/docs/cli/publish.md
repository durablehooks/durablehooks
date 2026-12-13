---
title: dh publish
description: Publish a customer event with the Durablehooks CLI.
---

`dh subscribe acme https://example.com/events --event invoice.paid` adds
`acme.main` without replacing other routes. Repeat `--event` for more
types. Use `--name billing` for a separate endpoint.

`dh publish invoice.paid --to acme --id inv_42 -d @event.json --json`
returns the event's request ID, duplicate flag and delivery IDs. Use
`dh requests list --origin outgoing` and `dh requests deliveries <request-id>`.
[Set up subscribers](/docs/sending) before publishing. The managed MCP
server lists subscriptions without URLs. Real sends require both
`dh mcp --allow-publish` and `confirmed: true` on `publish_event`.
