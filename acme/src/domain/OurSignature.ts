/**
 * The service's own signature on a delivery, checked as the Standard
 * Webhooks specification says a receiver checks one: what Acme does with
 * the signing secret the service shows for a destination.
 *
 * Every delivery carries `webhook-id`, `webhook-timestamp` (unix seconds)
 * and `webhook-signature` (the service's documentation, "What a delivery
 * carries"). The secret is `whsec_` and the key in base64; the signature is
 * `v1,` and the base64 of the HMAC-SHA256 of `<id>.<timestamp>.<body>`
 * under that key; the header may hold several, separated by spaces (two
 * while a secret is rolled, or a sender's own beside the service's), and
 * any one that matches will do. Written from the specification, not from
 * the service's code, on WebCrypto through `effect/crypto`. How old the
 * timestamp may be is the check's to say.
 */
import { Effect, Result } from "effect";
import { Mac } from "effect/crypto";
import { Base64 } from "effect/encoding";

export const idHeader = "webhook-id";
export const timestampHeader = "webhook-timestamp";
export const signatureHeader = "webhook-signature";

const encoder = new TextEncoder();

/** The key a `whsec_` secret holds, or `null` when it is not one. */
const keyBytes = (secret: string): Uint8Array | null => {
  if (!secret.startsWith("whsec_")) {
    return null;
  }
  const decoded = Base64.decode(secret.slice("whsec_".length));
  return Result.isFailure(decoded) || decoded.success.length === 0
    ? null
    : decoded.success;
};

/** What the service's signature on a delivery came to. */
export type OursChecked =
  /** One of its signatures is the service's, under the destination's secret. */
  | "verifies"
  /** All three headers arrived, and none of its signatures matched. */
  | "fails"
  /** One of the three headers did not arrive, or did not read. */
  | "missing";

/** The unix seconds of `webhook-timestamp`, or `null` when it does not read. */
export const timestampOf = (
  headers: Readonly<Record<string, string>>,
): number | null => {
  const value = headers[timestampHeader];
  return value !== undefined && /^\d{1,12}$/.test(value) ? Number(value) : null;
};

/** Checks the service's signature on a body with the destination's secret. */
export const verify = Effect.fn("OurSignature.verify")(function* (
  secret: string,
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
) {
  const id = headers[idHeader];
  const timestamp = headers[timestampHeader];
  const signatures = headers[signatureHeader];
  if (
    id === undefined ||
    id === "" ||
    timestampOf(headers) === null ||
    signatures === undefined
  ) {
    return "missing";
  }
  const bytes = keyBytes(secret);
  if (bytes === null) {
    // The secret the service showed is not one the specification reads:
    // nothing it signed with it can be checked as a receiver would.
    return "fails";
  }
  const mac = yield* Mac.Mac;
  const key = yield* Mac.key(Mac.hmacSha256, bytes).pipe(Effect.orDie);
  const head = encoder.encode(`${id}.${timestamp}.`);
  const content = new Uint8Array(head.length + body.length);
  content.set(head);
  content.set(body, head.length);
  for (const entry of signatures.split(" ")) {
    if (!entry.startsWith("v1,")) {
      continue;
    }
    const tag = Base64.decode(entry.slice("v1,".length));
    if (Result.isFailure(tag)) {
      continue;
    }
    if (yield* mac.verify(key, tag.success, content).pipe(Effect.orDie)) {
      return "verifies";
    }
  }
  return "fails";
});
