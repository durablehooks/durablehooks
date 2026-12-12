---
"durablehooks": patch
---

Connect a signed endpoint with `dh connect stripe --url <url>`. Incoming webhooks are held until you set the endpoint secret with `dh secrets set stripe`. An existing source must already enforce the chosen signing method.

For custom senders, `dh connect custom` now requires `--verify <preset>` and MCP `connect_custom` requires `verify`. Select `none` only to add no check, for example when your app authenticates the sender. Existing checks stay in place.

If you call the connections API directly, send `{ "target": { "source": "billing", "destination": "app", "url": "https://example.com/webhooks" }, "verify": "stripe" }`. The previous flat payload is refused. Update self-hosted deployments and the CLI together.
