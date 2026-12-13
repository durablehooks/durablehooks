/**
 * Checking held requests again (docs/signatures.md, "Checking again"):
 * what one check answers, which held requests a bulk check takes, and what
 * one call of it did. In its own module, as `ReplayedBatch` is, so the API
 * and its clients can name them without loading `Rechecks`, which does it.
 */
import { Schema } from "effect";
import { CheckOutcome } from "../domain/CheckOutcome.ts";
import { DeliveryVia } from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import { RequestId } from "../domain/RequestId.ts";
import { RequestOrigin } from "../domain/RequestOrigin.ts";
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
  /**
   * Whether it is a test event, which Durablehooks signed itself: one held
   * was made to fail on purpose, so it is no sign the secret is wrong.
   * Absent from an object before it was said.
   */
  test: Schema.optionalKey(Schema.Boolean),
});
export type CheckedAgain = typeof CheckedAgain.Type;

/**
 * A destination a person confirmed released requests may go to: by name,
 * and how it is reached, so a destination switched from `dh listen` to its
 * own URL since is not taken for the one confirmed.
 */
export const ExpectedTarget = Schema.Struct({
  destination: Schema.String,
  via: DeliveryVia,
});
export type ExpectedTarget = typeof ExpectedTarget.Type;

/**
 * Which held requests a bulk check takes: newest first. `through`,
 * `origin` and `expect` are the scope a person reviewed before confirming
 * (the dashboard's **Check held**), held to by the server, so what is
 * checked never grows past what was confirmed: a webhook held since is
 * newer than `through`, and a release routing would now send elsewhere
 * refuses the batch with nothing written (`CheckAgainScopeChanged`).
 */
export const CheckAgainQuery = Schema.Struct({
  /** Only requests from this source. */
  source: Schema.optional(Schema.String),
  /** Only requests older than this one: the `next` of the call before. */
  before: Schema.optional(RequestId),
  /** Only this one and requests older than it: the newest reviewed. */
  through: Schema.optional(RequestId),
  /** Only webhooks from the sender (`sender`), or only test events. */
  origin: Schema.optional(RequestOrigin),
  /** Routing at review time, including changes behind the same name. */
  routingVersion: Schema.optional(Schema.Int),
  /**
   * Exactly where a released request may go. When given, a batch in
   * which any request would be released to another set of destinations,
   * or by another way, is refused before anything is written.
   */
  expect: Schema.optional(Schema.Array(ExpectedTarget)),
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
