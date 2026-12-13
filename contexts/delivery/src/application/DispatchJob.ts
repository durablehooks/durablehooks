/**
 * The job a sender is handed for one delivery: the HTTP request to make.
 * The dispatcher Worker and `dh listen` both send it, and the relay carries
 * it, so it is a module of its own that neither has to load the use cases
 * that build it to read one.
 */
import { Schema } from "effect";
import { ClaimId } from "../domain/ClaimId.ts";
import { TimeoutSeconds } from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import { Headers } from "../domain/ReceivedRequest.ts";
import { RequestId } from "../domain/RequestId.ts";

/** Everything needed to send one delivery: the HTTP request to make. */
export class DispatchJob extends Schema.Class<DispatchJob>(
  "@durablehooks/delivery/DispatchJob",
)({
  deliveryId: DeliveryId,
  queuedVersion: Schema.optional(Schema.Int),
  queuedSubscribers: Schema.optional(Schema.Array(Schema.String)),
  /** Absent only for senders or environments predating claim tracking. */
  claimId: Schema.optional(ClaimId),
  requestId: RequestId,
  /** Where to send it: its destination's URL as routing has it now. */
  url: Schema.NonEmptyString,
  /** How long the destination has to answer, as routing has it now. */
  timeoutSeconds: TimeoutSeconds,
  method: HttpMethod,
  /** The headers to send, already filtered and with ours added. */
  headers: Headers,
  /** The body exactly as it was received. */
  body: Schema.Uint8Array,
}) {}
