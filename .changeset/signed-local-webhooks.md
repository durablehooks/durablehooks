---
durablehooks: patch
---

Test webhook signatures and duplicate handling locally with the bundled `test-webhooks` skill. The new `test_webhook` tool in `dh mcp --dev` sends a signed pair and a tampered copy, leaving business effects for your app's tests to verify.
