/**
 * Standard Webhooks (standardwebhooks.com): `webhook-id`,
 * `webhook-timestamp` (unix seconds) and `webhook-signature`, which holds
 * `v1,<base64>` entries separated by spaces, each the HMAC-SHA256 of
 * `<id>.<timestamp>.<body>` under the base64 after the secret's `whsec_`.
 * Entries of another version are passed over. It is also the signature
 * Durablehooks adds to every delivery (`OurSignature.ts`).
 *
 * The example is the specification's own.
 */
import type { Preset } from "../Preset.ts";

export const standardWebhooks: Preset = {
  name: "standard-webhooks",
  title: "Standard Webhooks",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "base64",
    signature: { header: "webhook-signature", prefix: "v1,", several: true },
    timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
    id: { header: "webhook-id" },
    signed: ["id", { literal: "." }, "timestamp", { literal: "." }, "body"],
    key: "base64",
  },
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt: "where the sender shows the endpoint's signing secret",
  },
  hints: {
    NoMatch:
      "The secret is the whole whsec_... text, prefix included, as the sender shows it.",
  },
  example: {
    from: "the Standard Webhooks specification",
    secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    at: "2021-02-25T15:02:40Z",
    headers: {
      "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    },
    body: '{"test": 2432232314}',
  },
};
