/**
 * One attempt as it arrived at a receiver, and what the receiver answered:
 * what Acme saw for itself. Never the body or a header's value: a hash of
 * the body, and whether what had to be checked held.
 *
 * The same attempt arriving again (the same delivery and number, which
 * delivery at least once allows) is one arrival with `repeats` counted up,
 * never a second one.
 */
import { Schema } from "effect";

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
}) {}
