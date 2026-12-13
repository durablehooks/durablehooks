---
"durablehooks": patch
---

`dh requests replay --dry-run` says where a replay would go now and what it would do at each destination, and sends nothing. A request its source stored unchecked, or that failed in report mode, is no longer replayed once the source enforces verification: `dh` says why and suggests a test event, and `dh deliveries replay --failed` says how many it left failed for that reason.
