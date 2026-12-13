---
"durablehooks": patch
---

Add customer destinations with `dh subscribe` or in your config and send signed events with `dh publish invoice.paid --to acme --id inv_42 -d @event.json`. Filter activity with `dh requests list --origin outgoing`.
