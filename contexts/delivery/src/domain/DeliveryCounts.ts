/**
 * How many of a request's deliveries are in each state: what a list of
 * requests shows beside each one. Read when the list is, because deliveries
 * go on changing after their request, which never does.
 */
import { Schema } from "effect";
import { Delivery } from "./Delivery.ts";

/** Only display fields. Neither destination URLs nor request data belong in the list. */
export const SingleDelivery = Schema.Struct({
  destination: Delivery.fields.destination,
  status: Delivery.fields.status,
  attemptCount: Delivery.fields.attemptCount,
  readyAt: Delivery.fields.readyAt,
  lastOutcome: Delivery.fields.lastOutcome,
  responseStatus: Delivery.fields.responseStatus,
  lastDurationMillis: Delivery.fields.lastDurationMillis,
});
export interface RequestDeliveries {
  readonly counts: DeliveryCounts;
  readonly singleDelivery?: typeof SingleDelivery.Type;
}

export const DeliveryCounts = Schema.Struct({
  pending: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
  /**
   * Cancelled by hand: neither delivered nor failed. Absent from an answer
   * from before deliveries could be, so optional, and missing is none.
   */
  cancelled: Schema.optionalKey(Schema.Int),
});
export type DeliveryCounts = typeof DeliveryCounts.Type;

/** The counts of a request with no deliveries. */
export const noDeliveries: DeliveryCounts = {
  pending: 0,
  delivered: 0,
  failed: 0,
  cancelled: 0,
};
