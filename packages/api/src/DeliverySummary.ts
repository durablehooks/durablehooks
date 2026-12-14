/** Explicit delivery fields shared by the CLI and hosted MCP. Never include responses or URLs. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Schema } from "effect";
export const Result = Schema.Struct({
  deliveryId: DeliveryId,
  requestId: RequestId,
  destination: Schema.String,
  status: Schema.String,
  attempts: Schema.Number,
  responseStatus: Schema.NullOr(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  outcome: Schema.NullOr(Schema.String),
});
export const describe = (d: Delivery) => ({
  deliveryId: d.id,
  requestId: d.requestId,
  destination: d.destination,
  status: d.status,
  attempts: d.attemptCount,
  responseStatus: d.responseStatus,
  durationMs: d.lastDurationMillis,
  outcome: d.lastOutcome,
});
