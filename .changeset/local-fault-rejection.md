---
"durablehooks": patch
---

`dh trigger --dev --fault` now passes when your handler rejects the faulted signature with 400, 401 or 403. Acceptance, redirects, missing routes, rate limits, server errors and connection failures still exit 1. The result shows the fault and a note on what the status proves. The same applies to `dh replay` and the `dh mcp --dev` tools.
