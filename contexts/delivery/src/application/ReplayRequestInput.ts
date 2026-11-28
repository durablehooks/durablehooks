/**
 * A request to replay, with where routing sends its source now: what the
 * host gives `Replays.replayRequest`, as it gives `Requests.receive` the
 * targets of a new webhook. The delivery context never reads routing.
 */
import { Schema } from "effect";
import { DeliveryTarget } from "../domain/Delivery.ts";
import { RequestId } from "../domain/RequestId.ts";

export const ReplayRequestInput = Schema.Struct({
  id: RequestId,
  /**
   * The destinations to replay it to, as routing has them now: the
   * caller's reading, as `Requests.receive` is given its targets.
   */
  targets: Schema.Array(DeliveryTarget),
});
export type ReplayRequestInput = typeof ReplayRequestInput.Type;
