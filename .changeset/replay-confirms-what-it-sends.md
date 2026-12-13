---
"durablehooks": patch
---

`dh requests replay --dry-run` says where a replay would go now and what it would do at each destination, and sends nothing. A request its source stored unchecked, or that failed in report mode, is no longer replayed once the source enforces verification: `dh` says why and suggests a test event, and `dh deliveries replay --failed` says how many it left failed for that reason.

Use `dh deliveries replay <id> --dry-run` to check the destination and whether its address changed. A dry run sends nothing and does not reserve that address. If routing removed a destination or switched it between direct delivery and `dh listen`, replay refuses to send to the old address. Bulk replay reports how many deliveries it skipped.
