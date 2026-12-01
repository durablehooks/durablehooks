/**
 * Checking held requests again, as the API answers it
 * (`POST /environments/:id/requests/:requestId/verify` and
 * `POST /environments/:id/requests/verify`, docs/signatures.md, "Checking
 * again"): the delivery context's answers, with the check behind each
 * verdict typed, as `Verdicts.ts` types a request's.
 *
 * `outcome` says what came of each: `verified` (it passed and was given
 * its deliveries), `released` (its source no longer verifies, or now only
 * reports, so it was given them without passing), `held` (it failed
 * again; `verification` says why) or `notHeld` (it was not held, and
 * nothing was done).
 */
import {
  CheckedAgain,
  CheckedAgainBatch,
  CheckedAgainOutcome,
} from "@durablehooks/delivery/application/CheckedAgain";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Effect, Schema } from "effect";
import { RequestVerification } from "./Verdicts.ts";

/** What checking one request again did. */
export class RequestCheck extends Schema.Class<RequestCheck>(
  "@durablehooks/api/RequestCheck",
)({
  requestId: RequestId,
  /** The source it came from. */
  source: Schema.NullOr(Schema.String),
  outcome: CheckedAgainOutcome,
  /**
   * Its verdict as it is stored now: this check's, unless nothing was
   * done. `null` when it has none, as when its source no longer verifies.
   */
  verification: Schema.NullOr(RequestVerification),
  /** The deliveries this check gave it: none while it is held. */
  deliveries: Schema.Array(DeliveryId),
}) {}

/** What one call of a bulk check did, and where the next begins. */
export class RequestChecks extends Schema.Class<RequestChecks>(
  "@durablehooks/api/RequestChecks",
)({
  /** Each held request it checked, newest first. */
  checked: Schema.Array(RequestCheck),
  /** Pass as `before` for the next batch; `null` when none is left. */
  next: Schema.NullOr(RequestId),
}) {}

/** Which held requests a bulk check takes, as a client sends it. */
export const CheckAgainPayload = Schema.Struct({
  /** Only requests from this source. */
  source: Schema.optional(Schema.String),
  /** Only requests older than this one: the `next` of the call before. */
  before: Schema.optional(RequestId),
});

/**
 * A value of the delivery context's read again with the API's Schema, as
 * `Verdicts.ts` does: the check is ours, so one that does not read is a
 * defect.
 */
const retype = <From extends Schema.Top, To extends Schema.Top>(
  from: From,
  to: To,
) => {
  const encode = Schema.encodeEffect(Schema.toCodecJson(from));
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(to));
  return (value: From["Type"]) =>
    encode(value).pipe(Effect.flatMap(decode), Effect.orDie);
};

export const checkOf = retype(CheckedAgain, RequestCheck);
export const checksOf = retype(CheckedAgainBatch, RequestChecks);
