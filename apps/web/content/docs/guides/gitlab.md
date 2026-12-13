---
title: Receive GitLab webhooks on localhost
description: Forward a GitLab test event to your laptop and diagnose a missing X-Gitlab-Token.
---

For a GitLab webhook configured with a secret token, GitLab sends the token in `X-Gitlab-Token`. It proves the sender knows the token. It does not authenticate the body.

## Connect a test project

1. [Set up a local environment](/docs/local-development#receive-real-webhooks). Choose GitLab as the source and point the destination at your local route.
2. In your GitLab project, open **Settings** → **Webhooks**. Add the source URL, set a fresh secret token and select push events. Save the same token on the Durablehooks source.
3. Keep `dh listen` running in that environment. Send a test push from GitLab and open **Activity**.

## Find the failure

- **Nothing arrived** — compare the project URL with the source URL, including the path.
- **Held** — check that GitLab has a token and the source has the same value. Never paste it into an issue or log.
- **Verified but pending** — run `dh listener` in the selected environment. Check the port and route before retrying.

To protect the body on the last hop, [verify the destination signature](/docs/signed-deliveries) in your app.
