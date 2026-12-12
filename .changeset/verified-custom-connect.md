---
"durablehooks": patch
---

`dh connect custom --verify <preset>` and the MCP `connect_custom` tool's `verify` field route a custom source that enforces a signing preset, such as `stripe` or `standard-webhooks`, from its first webhook. Until `dh secrets set <source>` gives it a secret, everything sent to it is held. A source already routed without that preset is refused, not changed.
