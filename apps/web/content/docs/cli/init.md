---
title: dh init
description: Start without an account with the Durablehooks CLI.
---

Run `npx durablehooks init` and choose **Receive webhooks** or **Send webhooks**.
With no terminal, the default is Receive. You can also choose explicitly.

```bash
npx durablehooks init receive
npx durablehooks inbox --guest
```

Paste the URL into your provider’s test settings, send a test event and run
the second command to inspect the payload. The URL accepts up to 20 UTF-8
POST bodies of 32 KiB each over one hour. Anyone with the URL can post.
Keep real customer data out of test events. The inbox captures only, with
no signature checks, forwarding or replay.

The CLI saves a private reader key in its credentials file. Repeat
`init receive` on the same API to see the URL again. After expiry it creates
a new inbox. `init receive --json` returns the URL, expiry in epoch milliseconds
and request count. `inbox --guest --json` includes the bodies. Keep that output
out of shared logs. Browser inboxes and CLI inboxes are separate.

To keep the same URL, sign in on the creating machine with `dh login`.
Before expiry, run `dh inbox --keep -e <environment-id>` against the same API.
This permanently binds the URL to that environment. Only future webhooks
enter Activity. Earlier test bodies become inaccessible and expire on their
original schedule. An API key cannot claim the URL.

```bash
npx durablehooks init send --recipient acme --url https://customer.example.com/events --event invoice.paid
```

This writes a new `durablehooks.config.ts` with one subscriber in your
current directory. It leaves existing files alone. No event is sent.
[Set up customer delivery](/docs/sending#add-a-subscriber) when you’re ready.
Use `dh subscribe` for an existing environment. Applying a config replaces
that environment’s routing.
