/**
 * What the service's API said about an event's request when it was last
 * read: each delivery it made, how it stands, and its attempts. Only what
 * the check compares, copied from the API's answer, which Acme reads with
 * small Schemas of its own (`adapters/ServiceHttp.ts`).
 */
import { Schema } from "effect";

/** How an attempt ended, as the API records it. */
export class SaidAttempt extends Schema.Class<SaidAttempt>("acme/SaidAttempt")({
  number: Schema.Int,
  /** `Responded`, `Unreachable` or `TimedOut`. */
  outcome: Schema.String,
  /** The status, when it responded. */
  status: Schema.NullOr(Schema.Int),
}) {}

export class SaidDelivery extends Schema.Class<SaidDelivery>(
  "acme/SaidDelivery",
)({
  id: Schema.String,
  destination: Schema.String,
  /** `pending`, `delivered` or `failed`. */
  status: Schema.String,
  attemptCount: Schema.Int,
  attempts: Schema.Array(SaidAttempt),
}) {}

export class Said extends Schema.Class<Said>("acme/Said")({
  /** When it was read, in milliseconds since the epoch. */
  readAt: Schema.Int,
  deliveries: Schema.Array(SaidDelivery),
}) {}

/** As it is stored: JSON text. */
export const SaidFromJson = Schema.fromJsonString(Said);
