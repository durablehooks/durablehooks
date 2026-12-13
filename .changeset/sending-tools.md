---
"durablehooks": patch
---

Find outgoing events and failures with `list_outgoing_events` in `dh mcp`. Use `--allow-subscribe` and explicit confirmation to add a customer endpoint with `subscribe_endpoint`. Re-adding a removed subscriber now gives it a new signing key and keeps previous deliveries with the original endpoint.
