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
 * nothing was done). `test` says it is a test event.
 */
import {
  CheckedAgain,
  CheckedAgainBatch,
  CheckedAgainOutcome,
  ExpectedTarget,
} from "@durablehooks/delivery/application/CheckedAgain";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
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
  /**
   * The deliveries this check gave it: none while it is held. Queued, not
   * yet attempted: what each destination answered is on the request.
   */
  deliveries: Schema.Array(DeliveryId),
  /**
   * Whether it is a test event, made to fail on purpose when held. Absent
   * from a server before it was said.
   */
  test: Schema.optionalKey(Schema.Boolean),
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

/**
 * Which held requests a bulk check takes, as a client sends it. The last
 * four are a scope reviewed before confirming, which the server holds the
 * call to; a client that sends none checks every held request it names,
 * as before they were added.
 */
export const CheckAgainPayload = Schema.Struct({
  /** Only requests from this source. */
  source: Schema.optional(Schema.String),
  /** Only requests older than this one: the `next` of the call before. */
  before: Schema.optional(RequestId),
  /** Only this one and requests older than it: the newest reviewed. */
  through: Schema.optional(RequestId),
  /** Only the sender's webhooks (`sender`), or only test events (`test`). */
  origin: Schema.optional(RequestOrigin),
  /** Routing at review time, including changes behind the same name. */
  routingVersion: Schema.optional(Schema.Int),
  /**
   * Exactly the destinations a released request may go to, and how each
   * is reached: a release routing would send otherwise refuses the call.
   */
  expect: Schema.optional(Schema.Array(ExpectedTarget)),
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
