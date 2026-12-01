/**
 * Checking held requests again (docs/signatures.md, "Checking again"):
 * what one check answers, which held requests a bulk check takes, and what
 * one call of it did. In its own module, as `ReplayedBatch` is, so the API
 * and its clients can name them without loading `Rechecks`, which does it.
 */
import { Schema } from "effect";
import { CheckOutcome } from "../domain/CheckOutcome.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import { RequestId } from "../domain/RequestId.ts";
import { Verification } from "../domain/Verification.ts";

/**
 * The most held requests one bulk check takes. More are taken by the calls
 * that follow, each given the last one's `next`, as a bulk replay is.
 */
export const checkAgainBatchSize = 100;

/**
 * What came of asking to check one request again: one of `CheckOutcome`'s,
 * or `notHeld`, when it was not held (never checked, verified, or failed
 * under `report`) and nothing was done. Asking is never an error.
 */
export const CheckedAgainOutcome = Schema.Literals([
  ...CheckOutcome.literals,
  "notHeld",
]);
export type CheckedAgainOutcome = typeof CheckedAgainOutcome.Type;

/** What one request's check again did. */
export const CheckedAgain = Schema.Struct({
  requestId: RequestId,
  /** The source it came from, as it was read when it arrived. */
  source: Schema.NullOr(Schema.String),
  outcome: CheckedAgainOutcome,
  /**
   * Its verdict as it is stored now: this check's, unless nothing was
   * done (`notHeld`), when it is the one it had. `null` when it has none.
   */
  verification: Schema.NullOr(Verification),
  /** The deliveries this check gave it, in routing's order; none if held. */
  deliveries: Schema.Array(DeliveryId),
});
export type CheckedAgain = typeof CheckedAgain.Type;

/** Which held requests a bulk check takes: newest first. */
export const CheckAgainQuery = Schema.Struct({
  /** Only requests from this source. */
  source: Schema.optional(Schema.String),
  /** Only requests older than this one: the `next` of the call before. */
  before: Schema.optional(RequestId),
});
export type CheckAgainQuery = typeof CheckAgainQuery.Type;

/** What one call of a bulk check did. */
export const CheckedAgainBatch = Schema.Struct({
  /** Each held request it checked, newest first. */
  checked: Schema.Array(CheckedAgain),
  /**
   * Pass as `before` for the next batch; `null` when no held request the
   * query names is left. One still held stays in the held set, so the next
   * batch is found by identifier, not by taking the first again.
   */
  next: Schema.NullOr(RequestId),
});
export type CheckedAgainBatch = typeof CheckedAgainBatch.Type;
