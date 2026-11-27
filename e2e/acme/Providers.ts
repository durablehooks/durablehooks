/**
 * Webhooks as two real providers send them: the payload's shape, the
 * headers, and a signature over the exact bytes.
 *
 * The signing secrets are Acme's own and are printed in its cheat sheet, so
 * a receiver can check a signature the way it would check the provider's.
 * Only the parts a webhook platform must carry through untouched are here;
 * this is not a model of either provider's API.
 */
import { createHmac, randomUUID } from "node:crypto";
import { DateTime } from "effect";

export const stripeSecret = "whsec_acme_local_only";
export const githubSecret = "acme-github-local-only";

export interface Webhook {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

const encoder = new TextEncoder();

const randomId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

/**
 * A Stripe event. `Stripe-Signature` is `t=<seconds>,v1=<hex>`, the HMAC of
 * `<seconds>.<body>` with the endpoint's secret.
 */
export const stripe = (event: string, now: DateTime.Utc): Webhook => {
  const created = Math.floor(DateTime.toEpochMillis(now) / 1000);
  const payload = {
    id: randomId("evt"),
    object: "event",
    api_version: "2024-06-20",
    created,
    type: event,
    livemode: false,
    pending_webhooks: 1,
    request: { id: randomId("req"), idempotency_key: randomUUID() },
    data: {
      object: {
        id: randomId("pi"),
        object: "payment_intent",
        amount: 2000,
        currency: "usd",
        status: "succeeded",
        metadata: { order: "acme-1001" },
      },
    },
  };
  const body = encoder.encode(JSON.stringify(payload, null, 2));
  const signature = createHmac("sha256", stripeSecret)
    .update(`${created}.`)
    .update(body)
    .digest("hex");
  return {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
      "stripe-signature": `t=${created},v1=${signature}`,
    },
    body,
  };
};

/**
 * A GitHub delivery. `X-Hub-Signature-256` is `sha256=<hex>`, the HMAC of
 * the body with the hook's secret.
 */
export const github = (event: string, now: DateTime.Utc): Webhook => {
  const payload =
    event === "ping"
      ? {
          zen: "Keep it logically awesome.",
          hook_id: 1,
          hook: { type: "Repository" },
        }
      : {
          ref: "refs/heads/main",
          before: "0".repeat(40),
          after: randomUUID().replaceAll("-", "").padEnd(40, "0"),
          repository: {
            id: 1,
            name: "storefront",
            full_name: "acme/storefront",
          },
          pusher: { name: "acme-bot", email: "bot@example.com" },
          head_commit: {
            message: "Ship the storefront",
            timestamp: DateTime.formatIso(now),
          },
        };
  const body = encoder.encode(JSON.stringify(payload));
  const signature = createHmac("sha256", githubSecret)
    .update(body)
    .digest("hex");
  return {
    headers: {
      "content-type": "application/json",
      "user-agent": "GitHub-Hookshot/acme",
      "x-github-event": event,
      "x-github-delivery": randomUUID(),
      "x-github-hook-id": "1",
      "x-hub-signature-256": `sha256=${signature}`,
    },
    body,
  };
};
