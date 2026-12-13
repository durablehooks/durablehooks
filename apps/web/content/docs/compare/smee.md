---
title: Durablehooks vs Smee for GitHub webhooks
description: Choose a GitHub webhook proxy or simulate signed pushes before installing a GitHub App.
---

Building a GitHub App with Probot? [Smee](https://smee.io/) gives you a channel URL that works with Probot’s webhook proxy setting. For a repeatable failure test without a repository or a public channel, use Durablehooks locally.

## Forward a live event with Smee

Create a channel and give its URL to GitHub as the webhook URL. Set `WEBHOOK_PROXY_URL` to the channel URL in your local Probot app, then restart it. Smee relays payloads over server-sent events. Keep the channel private and verify the GitHub signature in the handler.

## Reproduce a push offline

With [dh installed](/docs/cli#install-the-cli), point a local session at the same handler path.

```bash
dh dev github --to localhost:3000/api/github/webhooks
```

Load the printed development key in your app. In another terminal run

```bash
dh trigger github push --dev
dh trigger github push --dev --fault tampered
```

Your handler should accept only the first request. [Check the header and body](/docs/guides/github) if both fail.

## Switch back to real events

Restore the key for the real endpoint. To keep a managed delivery history, [connect a test repository](/docs/routing#connecting-polar-or-github) and use a local destination with `dh listen`. Confirm a sandbox push arrives before removing the previous route. Avoid running both against live data.

Compared on 13 December 2026.
