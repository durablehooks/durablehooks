/**
 * Webhooks as two real providers send them: the payload's shape, the
 * headers, and a signature over the exact bytes.
 *
 * The signing secrets are Acme's own and are printed in its cheat sheet, so
 * a receiver can check a signature the way it would check the provider's.
 * Only the parts a webhook platform must carry through untouched are here;
 * this is not a model of either provider's API.
 *
 * And the checks a receiving app runs, written from the libraries' own
 * documented behaviour, not from Durablehooks' code: Stripe's
 * (`stripe.webhooks.constructEvent`) and a Standard Webhooks library's
 * (`new Webhook(secret).verify`), each with its five-minute tolerance.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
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

/** `ok`, or why a check refused, in the library's words. */
export type Verdict = string;

/** Five minutes, both libraries' default tolerance. */
const toleranceSeconds = 300;

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Stripe's check, as `stripe.webhooks.constructEvent` runs it: the header's
 * `t` and every `v1`, an HMAC-SHA256 of `<t>.<body>` with the endpoint's
 * secret as text, matched in constant time, and `t` within five minutes of
 * `nowSeconds`.
 */
export const verifyStripe = (
  header: string | undefined,
  body: Uint8Array,
  secret: string,
  nowSeconds: number,
): Verdict => {
  if (header === undefined) {
    return "no Stripe-Signature header";
  }
  const pairs = header.split(",").map((pair) => {
    const at = pair.indexOf("=");
    return [pair.slice(0, at), pair.slice(at + 1)] as const;
  });
  const t = Number(pairs.find(([key]) => key === "t")?.[1]);
  const v1s = pairs.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!Number.isInteger(t) || v1s.length === 0) {
    return "Unable to extract timestamp and signatures from header";
  }
  const expected = createHmac("sha256", secret)
    .update(`${t}.`)
    .update(body)
    .digest("hex");
  if (!v1s.some((v1) => sameText(v1, expected))) {
    return "No signatures found matching the expected signature for payload";
  }
  if (Math.abs(nowSeconds - t) > toleranceSeconds) {
    return "Timestamp outside the tolerance zone";
  }
  return "ok";
};

/**
 * A Standard Webhooks library's check, as `new Webhook(secret).verify`
 * runs it: `webhook-id`, `webhook-timestamp` within five minutes of
 * `nowSeconds`, and among the space-separated `v1,<base64>` entries of
 * `webhook-signature` one that is the HMAC-SHA256 of
 * `<id>.<timestamp>.<body>` with the base64 after `whsec_`.
 */
export const verifyStandardWebhooks = (
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
  secret: string,
  nowSeconds: number,
): Verdict => {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signature = headers["webhook-signature"];
  if (id === undefined || timestamp === undefined || signature === undefined) {
    return "Missing required headers";
  }
  const t = Number(timestamp);
  if (!Number.isInteger(t)) {
    return "Invalid Signature Headers";
  }
  if (Math.abs(nowSeconds - t) > toleranceSeconds) {
    return "Message timestamp too old or too new";
  }
  // Strictly base64, as the libraries read it: Buffer would pass over a
  // character it cannot read, and check with some other key.
  const encoded = secret.replace(/^whsec_/, "");
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      encoded,
    )
  ) {
    return "The signing secret is not base64";
  }
  const key = Buffer.from(encoded, "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.`)
    .update(body)
    .digest("base64");
  const matched = signature.split(" ").some((entry) => {
    const [version, value] = entry.split(",");
    return version === "v1" && value !== undefined && sameText(value, expected);
  });
  return matched ? "ok" : "No matching signature found";
};
