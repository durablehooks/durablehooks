---
"durablehooks": patch
---

Keep built-in provider examples when testing a handler that verifies the Durablehooks destination signature. For example, `dh dev github --as standard-webhooks --to localhost:3000/webhooks` works with `dh trigger github push --dev`.
