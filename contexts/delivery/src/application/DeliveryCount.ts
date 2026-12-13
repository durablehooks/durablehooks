/**
 * How many deliveries are in a state now, and which are counted: the read
 * model behind a list's badge and the counts beside its status filter. In
 * its own module so the API and its clients can name it without loading
 * `DeliveryReads`, which answers it.
 */
import { Direction } from "../domain/RequestOrigin.ts";
import { Schema } from "effect";
import { DeliveryStatus } from "../domain/Delivery.ts";

/**
 * The most deliveries a count counts. Past it the answer says only that
 * there are more: every read in an environment is bounded, a count too.
 */
export const countCap = 100;

/** Which deliveries a count counts: the narrowing a list takes. */
export const CountDeliveriesQuery = Schema.Struct({
  /** Only deliveries in this state now. */
  status: DeliveryStatus,
  /** Only deliveries to this destination. */
  direction: Schema.optional(Direction),
  destination: Schema.optional(Schema.String),
  /** Only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
});
export type CountDeliveriesQuery = typeof CountDeliveriesQuery.Type;

/**
 * How many deliveries are in a state now, up to `countCap`: "37", or with
 * `more`, "100+". Whatever settled them and however often, it is what they
 * are now, so a failed delivery replayed and delivered is not counted as
 * failed.
 */
export const DeliveryCount = Schema.Struct({
  /** How many, never more than `countCap`. */
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: countCap })),
  /** Whether there are more than `count`: only ever with `count` at the cap. */
  more: Schema.Boolean,
});
export type DeliveryCount = typeof DeliveryCount.Type;
