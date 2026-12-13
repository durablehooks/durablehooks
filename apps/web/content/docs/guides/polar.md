---
title: Test Polar subscription webhooks locally
description: Simulate subscription.active, check signing keys and confirm access is granted once.
---

Start with a test user who has no subscription. Decide what should change when Polar sends `subscription.active`. For example, grant access to one workspace and queue one welcome email.

## Run a signed example

[Install the CLI](/docs/cli#install-the-cli) and run this in your project.

```bash
dh dev polar --to localhost:3000/webhooks
```

Run the printed export in the shell that starts your app. Read `DURABLEHOOKS_SIGNING_SECRET` there and [verify the raw body](/docs/guides/standard-webhooks). Keep the key out of source control.

From another terminal in the same directory, run

```bash
dh example polar subscription.active
dh trigger polar subscription.active --dev --repeat 2
dh trigger polar subscription.active --dev --fault tampered
```

Match the example’s customer to a local test record. Both copies should succeed, with one access grant and one queued email. The altered request should fail before either action. No subscription was created in Polar.

## Confirm the real connection

[Connect Polar](/docs/routing#connecting-polar-or-github) in a test environment. For manual setup use a Raw endpoint and its own Standard Webhooks secret. Older Polar keys may need rotating. Keep the local test key separate.

Trigger a sandbox subscription. Find it in **Activity** and confirm **Verified**, a successful delivery and the change in your app. A generated example only covers the handler.
