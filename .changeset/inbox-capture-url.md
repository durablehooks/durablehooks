---
"durablehooks": patch
---

Add `dh inbox`, which prints the environment's capture URL: the first of `inbox`, `inbox-2` and so on that routing gives no handler or signature check, the same one the dashboard's Webhooks screen offers. It only reads. `--json` adds the source, environment and routing version. On stderr it says the URL is capture only and points to `dh connect --help`, rather than a command that would not carry the environment it was given.
