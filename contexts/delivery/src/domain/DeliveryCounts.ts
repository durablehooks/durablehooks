/**
 * How many of a request's deliveries are in each state: what a list of
 * requests shows beside each one. Read when the list is, because deliveries
 * go on changing after their request, which never does.
 */
import { Schema } from "effect";

export const DeliveryCounts = Schema.Struct({
  pending: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
});
export type DeliveryCounts = typeof DeliveryCounts.Type;

/** The counts of a request with no deliveries. */
export const noDeliveries: DeliveryCounts = {
  pending: 0,
  delivered: 0,
  failed: 0,
};
