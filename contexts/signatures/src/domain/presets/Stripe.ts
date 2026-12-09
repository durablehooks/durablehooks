/**
 * Stripe: `Stripe-Signature: t=<unix seconds>,v1=<hex>`, the HMAC-SHA256
 * of `<t>.<body>` under the signing secret's text, `whsec_` and all.
 * `v1` repeats while a secret is rolled; `v0` and any other field are
 * passed over. Stripe's libraries allow five minutes either side.
 *
 * Stripe publishes no example with its secret, so the example's signature
 * was computed with `node:crypto`, apart from the code under test, and the
 * test computes it again the same way.
 */
import type { Preset } from "../Preset.ts";

export const stripe: Preset = {
  name: "stripe",
  title: "Stripe",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "hex",
    signature: { header: "stripe-signature", field: "v1", several: true },
    timestamp: {
      header: "stripe-signature",
      field: "t",
      toleranceSeconds: 300,
    },
    signed: ["timestamp", { literal: "." }, "body"],
  },
  secret: {
    label: "Signing secret",
    looksLike: "whsec_...",
    foundAt: "Developers, Webhooks, your endpoint, Signing secret",
  },
  addressAt: "Developers, Webhooks, Add destination",
  hints: {
    NoMatch:
      "Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
    TimestampOutside:
      "Stripe signs every attempt when it sends it, so a webhook sent again from a saved copy carries its old time.",
  },
  example: {
    from: "computed with node:crypto: Stripe publishes no signed example",
    secret: "whsec_test_secret_for_examples_only",
    at: "2025-01-01T00:00:30Z",
    headers: {
      "stripe-signature":
        "t=1735689600,v1=0e0bcd8c85392d861ea341f1672b09b4449d99f24c814a4aa784b82598487c2f",
    },
    body: '{"id":"evt_test_webhook","object":"event","type":"payment_intent.succeeded"}',
  },
};
