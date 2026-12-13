/**
 * A request to replay, with where routing sends its source now: what the
 * host gives `Replays.replayRequest`, as it gives `Requests.receive` the
 * targets of a new webhook. The delivery context never reads routing, so
 * the host also gives which sources enforce verification now
 * (`ReplayConditions.ts`), and, when a person confirmed what they were
 * shown, what that was.
 */
import { Schema } from "effect";
import { DeliveryTarget } from "../domain/Delivery.ts";
import { RequestId } from "../domain/RequestId.ts";
import { ReplayPolicy, TargetExpectation } from "./ReplayConditions.ts";

export const ReplayRequestInput = Schema.Struct({
  id: RequestId,
  /**
   * The destinations to replay it to, as routing has them now: the
   * caller's reading, as `Requests.receive` is given its targets.
   */
  targets: Schema.Array(DeliveryTarget),
  /** Absent: no source enforces verification (`noPolicy`). */
  policy: Schema.optionalKey(ReplayPolicy),
  /**
   * The destinations a person was shown, each with its delivery as shown:
   * refused (`ReplayStale`) unless the targets and deliveries are exactly
   * those. Absent: replayed as routing has it, unconfirmed.
   */
  expect: Schema.optionalKey(Schema.Array(TargetExpectation)),
});
export type ReplayRequestInput = typeof ReplayRequestInput.Type;
