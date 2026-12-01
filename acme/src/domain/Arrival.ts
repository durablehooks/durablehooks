/**
 * One attempt as it arrived at a receiver, and what the receiver answered:
 * what Acme saw for itself. Never the body or a header's value: a hash of
 * the body, and whether what had to be checked held.
 *
 * The same attempt arriving again (the same delivery and number, which
 * delivery at least once allows) is one arrival with `repeats` counted up,
 * never a second one.
 *
 * An attempt of an event whose source the service verifies also says what
 * its signatures came to (`ArrivedSignatures`): the provider's, made fresh
 * by the service, and the service's own. Their times and the delivery's
 * identifier are kept, as the attempt's number is; never a signature.
 */
import { Schema } from "effect";

/** What the signatures on one attempt came to, as it arrived. */
export class ArrivedSignatures extends Schema.Class<ArrivedSignatures>(
  "acme/ArrivedSignatures",
)({
  /** The `Stripe-Signature`'s `t`, in unix seconds; `null` when it had none that reads. */
  providerTimestamp: Schema.NullOr(Schema.Int),
  /** One of its `v1` signatures is Stripe's of `<t>.<body>` under the source's secret. */
  providerMatches: Schema.Boolean,
  /** `webhook-id`, the delivery's identifier; `null` when it did not arrive. */
  webhookId: Schema.NullOr(Schema.String),
  /** `webhook-timestamp`, in unix seconds; `null` when it did not arrive as one. */
  webhookTimestamp: Schema.NullOr(Schema.Int),
  /**
   * The service's signature, checked with the destination's signing
   * secret: `unchecked` when Acme could not read that secret, which is
   * Acme's failing, not the service's.
   */
  ours: Schema.Literals(["verifies", "fails", "missing", "unchecked"]),
  /** `x-durablehooks-verified`: `true`, `false`, anything `other`, or `null` when absent. */
  verified: Schema.NullOr(Schema.Literals(["true", "false", "other"])),
}) {}

/** As it is stored: JSON text. */
export const ArrivedSignaturesFromJson =
  Schema.fromJsonString(ArrivedSignatures);

export class Arrival extends Schema.Class<Arrival>("acme/Arrival")({
  receiver: Schema.String,
  /** `x-durablehooks-delivery-id`, or `null` if it did not arrive. */
  deliveryId: Schema.NullOr(Schema.String),
  /** `x-durablehooks-request-id`, or `null` if it did not arrive. */
  requestId: Schema.NullOr(Schema.String),
  /** `x-durablehooks-attempt`, or `null` if it did not arrive as a number. */
  attempt: Schema.NullOr(Schema.Int),
  arrivedAt: Schema.DateTimeUtc,
  /** SHA-256 of the body that arrived, in hex. */
  bodyHash: Schema.String,
  /** The provider's signature still verifies against what arrived. */
  signatureOk: Schema.Boolean,
  /** The sender's headers that did not arrive, by name. */
  missingHeaders: Schema.Array(Schema.String),
  /** The hop's header arrived with the value Acme gave it. */
  hopArrived: Schema.Boolean,
  answeredStatus: Schema.Int,
  answeredDelaySeconds: Schema.Int,
  /** How many more times the same attempt arrived. */
  repeats: Schema.Int,
  /** For an event whose source the service verifies: its signatures. */
  signatures: Schema.optionalKey(ArrivedSignatures),
}) {}
