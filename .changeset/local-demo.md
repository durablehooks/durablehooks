---
"durablehooks": patch
---

Add `dh demo`, which shows the local loop before you point `dh dev` at your own handler. A temporary loopback handler gets a signed Polar event, fails with 503, then gets the same delivery replayed for one notification. A second replay is ignored as a duplicate and a tampered body is rejected. It uses no account, project files, session or network, and removes its handler, key and history when it ends.
