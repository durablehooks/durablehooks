---
"durablehooks": patch
---

Connect a signed endpoint with `dh connect stripe --url <url>`. Incoming webhooks are held until you set the endpoint secret with `dh secrets set stripe`. An existing source must already enforce the chosen signing method.

For custom senders, `dh connect custom` now requires `--verify <preset>` and MCP `connect_custom` requires `verify`. Select `none` only to add no check, for example when your app authenticates the sender. Existing checks stay in place.

If you have CLI 0.0.3 or earlier, use Get started in the dashboard until you upgrade the CLI and restart your MCP client. The managed service refuses older custom connections because they cannot request a signature check.

If you call the connections API directly, send `{ "target": { "source": "billing", "destination": "app", "url": "https://example.com/webhooks" }, "verify": "stripe" }`. The previous flat payload is refused. Update self-hosted deployments and the CLI together.
