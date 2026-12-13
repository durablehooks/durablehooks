/**
 * A page of deliveries, and the query that asks for one. The shape the API
 * serves and its clients read, in its own module so they need not load the
 * use case that reads it.
 */
import { Direction } from "../domain/RequestOrigin.ts";
import { Schema } from "effect";
import { Delivery, DeliveryStatus } from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import { PageSize } from "./PageSize.ts";

export const ListDeliveriesQuery = Schema.Struct({
  limit: PageSize,
  /** Return only deliveries older than this one. */
  before: Schema.optional(DeliveryId),
  /** Return only deliveries in this state. */
  status: Schema.optional(DeliveryStatus),
  /** Return only deliveries to this destination. */
  direction: Schema.optional(Direction),
  destination: Schema.optional(Schema.String),
  /** Return only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
});
export type ListDeliveriesQuery = typeof ListDeliveriesQuery.Type;

export const DeliveryPage = Schema.Struct({
  items: Schema.Array(Delivery),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(DeliveryId),
});
export type DeliveryPage = typeof DeliveryPage.Type;
