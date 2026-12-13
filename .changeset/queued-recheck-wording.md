---
"durablehooks": patch
---

`dh requests verify` now says a request that passes is queued for delivery rather than delivered, and points to where its responses show. A test event that is still held is counted separately, does not ask for a secret and does not make the command exit 1.
