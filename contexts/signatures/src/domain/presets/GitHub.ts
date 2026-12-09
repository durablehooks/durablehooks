/**
 * GitHub: `X-Hub-Signature-256: sha256=<hex>`, the HMAC-SHA256 of the
 * body under the webhook's secret, as typed. No timestamp, so nothing to
 * make fresh. The example is the one GitHub's documentation gives.
 */
import type { Preset } from "../Preset.ts";

export const github: Preset = {
  name: "github",
  title: "GitHub",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "hex",
    signature: { header: "x-hub-signature-256", prefix: "sha256=" },
    signed: ["body"],
  },
  secret: {
    label: "Secret",
    looksLike: "the text you typed when you made the webhook",
    foundAt:
      "the repository's or organization's Settings, Webhooks, your webhook, Secret",
  },
  addressAt:
    "the repository's or organization's Settings, Webhooks, Add webhook, Payload URL",
  hints: {
    MissingHeader:
      "GitHub signs a webhook only when it has a secret: set one in its settings.",
    NoMatch:
      "GitHub never shows a webhook's secret again: if it is not known, set a new one at GitHub and here.",
  },
  example: {
    from: "GitHub's documentation, Validating webhook deliveries",
    secret: "It's a Secret to Everybody",
    at: "2024-01-01T00:00:00Z",
    headers: {
      "x-hub-signature-256":
        "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    },
    body: "Hello, World!",
  },
};
