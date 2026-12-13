---
"durablehooks": patch
---

Add `dh inbox`, which prints the environment's capture URL: the first of `inbox`, `inbox-2` and so on that routing gives no handler or signature check, the same one the dashboard's Webhooks screen offers. It only reads. `--json` adds the source, environment and routing version.
