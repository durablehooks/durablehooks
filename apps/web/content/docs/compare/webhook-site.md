---
title: Durablehooks vs Webhook.site
description: Compare temporary webhook URLs, request limits and what to do after capturing a test event.
---

Use [Webhook.site](https://docs.webhook.site/) when you want to collect requests or emails at a disposable address. Choose the Durablehooks guest inbox for a short webhook test with a separate reader credential.

## What fits in a free inbox?

|               | Webhook.site                          | Durablehooks guest inbox          |
| ------------- | ------------------------------------- | --------------------------------- |
| Request limit | 100 requests or emails                | 20 POST requests                  |
| Example use   | Inspect an email or HTTP callback     | Inspect a UTF-8 body up to 32 KiB |
| Once full     | The free URL stops accepting requests | Use a fresh inbox after expiry    |

The Durablehooks inbox lasts one hour. Anyone with the URL can send to it. Use synthetic data and keep the reader session private.

## Compare the same request

Open Webhook.site and copy the URL. In another tab, [get a Durablehooks test URL](/start). Run this once with each URL in place of the placeholder.

```bash
curl -i -H 'Content-Type: application/json' -d '{"order":"test-42"}' 'YOUR_TEST_URL'
```

Look for the order ID in both tabs. The body tells you what was sent. It cannot prove who sent it. To check authenticity, [connect a verified source](/docs/quickstart) and trigger a new sandbox event.

Compared on 13 December 2026.
