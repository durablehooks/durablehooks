/**
 * Svix: Standard Webhooks under its own header names, `svix-id`,
 * `svix-timestamp` and `svix-signature`. Clerk and Resend send webhooks
 * through it.
 *
 * The example is the one Svix's documentation gives, which is the
 * Standard Webhooks specification's.
 */
import type { Preset } from "../Preset.ts";

export const svix: Preset = {
  name: "svix",
  title: "Svix",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "base64",
    signature: { header: "svix-signature", prefix: "v1,", several: true },
    timestamp: { header: "svix-timestamp", toleranceSeconds: 300 },
    id: { header: "svix-id" },
    signed: ["id", { literal: "." }, "timestamp", { literal: "." }, "body"],
    key: "base64",
  },
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt:
      "the endpoint's page in the sender's webhooks portal (Clerk: Webhooks, your endpoint; Resend: Webhooks, your webhook), Signing secret",
  },
  addressAt:
    "the sender's webhooks portal (Clerk: Webhooks, Add Endpoint; Resend: Webhooks, Add Webhook), Endpoint URL",
  hints: {
    NoMatch:
      "Each endpoint has its own signing secret; it is the whole whsec_... text, prefix included.",
  },
  example: {
    from: "Svix's documentation, Verifying payloads manually",
    secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    at: "2021-02-25T15:02:40Z",
    headers: {
      "svix-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "svix-timestamp": "1614265330",
      "svix-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    },
    body: '{"test": 2432232314}',
  },
};
