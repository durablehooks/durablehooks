---
"durablehooks": patch
---

`dh dev` keeps a local handler for each source, so `dh dev stripe --to localhost:3000/stripe` followed by `dh dev analytics --to localhost:3000/analytics` no longer replaces the first. `dh trigger`, `dh scenario`, `dh inspect`, `dh replay` and `dh mcp --dev` work across them by source, and a delivery still only replays to the address and signing scheme it was sent with. `dh dev` lists every target and whether its signing key is ready, `dh dev <source> --stop` deselects one, and `dh dev --stop` clears all of them, even from a damaged session. Run in a subdirectory, `dh dev` adds to the enclosing project. The local MCP server adds a read-only `list_targets` tool. Sessions from earlier versions keep working.
