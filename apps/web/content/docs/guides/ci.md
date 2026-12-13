---
title: Test webhook handlers in CI
description: Fail a build when a valid Stripe event is rejected or a tampered one is accepted.
---

Use an isolated job with an empty test database and outbound email disabled. Pin the Durablehooks CLI as a dev dependency. No provider credentials are needed.

Check `./node_modules/.bin/dh --version` first. The script below needs a version newer than 0.0.3. On 0.0.3 even expected rejections exit 1, so assert the attempt status in your test harness instead.

## Prepare the handler

Run `./node_modules/.bin/dh dev stripe --to localhost:3000/billing --json` from the project directory. In the test harness read the returned `signingKeyFile` privately and pass its contents to the app as `STRIPE_WEBHOOK_SECRET`. Never echo the key or upload the session directory.

Start the app and wait for its readiness check. Run the following in the same directory.

```bash
set -eu
./node_modules/.bin/dh trigger stripe invoice.paid --dev --repeat 2 --json
./node_modules/.bin/dh trigger stripe invoice.paid --dev --fault tampered --json
```

## Assert the result

The first command expects successful responses. Query the test database for exactly one credit. The second expects a rejection (400, 401 or 403). Check the count again. If the route returns 404, the test should fail, even though the request did no work.

Stop the app and discard the workspace. Keep [managed deliveries](/docs/local-development#receive-real-webhooks) in a separate test so CI can run offline after installation.
