/**
 * Checking what arrived at a destination as a receiver checks it: with
 * `node:crypto`, apart from the code under test, as a Standard Webhooks
 * library and Stripe's library would.
 */
import { createHmac } from "node:crypto";
import type { Arrival } from "./Destinations.ts";

/** Each `v1,` signature in a Standard Webhooks header. */
export const signaturesIn = (header: string | undefined) =>
  (header ?? "").split(" ").filter((entry) => entry !== "");

/**
 * Whether a Standard Webhooks library would accept what arrived with this
 * secret: an HMAC-SHA256 of `<id>.<timestamp>.<body>` with the base64
 * after `whsec_`, among the signatures in the header.
 */
export const standardVerifies = (
  request: Pick<Arrival, "headers" | "body">,
  secret: string,
) => {
  const id = request.headers["webhook-id"] ?? "";
  const timestamp = request.headers["webhook-timestamp"] ?? "";
  const expected = `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${timestamp}.`)
    .update(request.body)
    .digest("base64")}`;
  return signaturesIn(request.headers["webhook-signature"]).includes(expected);
};

/** Stripe's `t` and every `v1`, read as `stripe.webhooks` reads them. */
export const stripeVerifies = (request: Arrival, secret: string) => {
  const fields = (request.headers["stripe-signature"] ?? "")
    .split(",")
    .map((field) => field.split("="));
  const t = fields.find(([name]) => name === "t")?.[1] ?? "";
  const expected = createHmac("sha256", secret)
    .update(`${t}.`)
    .update(request.body)
    .digest("hex");
  return {
    t: Number(t),
    matches: fields.some(
      ([name, value]) => name === "v1" && value === expected,
    ),
  };
};

/** A Stripe signature over `body` at `t`, as Stripe makes one. */
export const stripeSignature = (secret: string, t: number, body: string) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
