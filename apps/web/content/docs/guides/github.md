---
title: Verify GitHub webhooks in Node.js
description: Check X-Hub-Signature-256 against the raw request body and reproduce a failed signature on localhost.
---

Read the body as bytes before parsing JSON. Use the secret you set on the repository webhook. A GitHub access token won’t work.

## Check X-Hub-Signature-256

Pass the original buffer, the value of `request.headers["x-hub-signature-256"]` and the secret to this function. Reject a failed check before doing any work.

```js [verify-github.js]
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(body, header, secret) {
  if (!secret || typeof header !== "string") return false;
  const mac = createHmac("sha256", secret).update(body).digest("hex");
  const expected = Buffer.from("sha256=" + mac);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
```

With Express, put `express.raw({ type: "application/json" })` on this route before the global JSON parser and send JSON from GitHub. With a Fetch request, use `Buffer.from(await request.arrayBuffer())`.

## Why the signature fails

If the header is missing, set a secret on the webhook and send a new delivery. The older X-Hub-Signature header uses a different algorithm. A ping tests the connection, so check the event type before starting a build.

Try the [signature verifier](/tools/webhook-signature-verifier) with sample data. Generate a signature, add a space to the body and check again. Even if the JSON means the same thing, the signature changes.

## Test locally

[Install the CLI](/docs/cli#install-the-cli). Run the first command, load the printed development key in your app and start the handler. Run the triggers in a second terminal in the same directory.

```bash
dh dev github --to localhost:3000/webhooks
dh trigger github push --dev
dh trigger github push --dev --fault tampered
```

Expect a 2xx, then a rejection. A valid signature alone cannot tell you whether you've processed this event. [Test duplicates](/docs/guides/duplicates) before connecting a real sender.
