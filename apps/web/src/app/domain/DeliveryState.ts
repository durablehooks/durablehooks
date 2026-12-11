/**
 * Where a delivery stands, as a person needs to read it. The API has four
 * statuses; a person needs a fifth: a pending delivery that has been
 * attempted and is waiting out the wait before its next attempt is
 * retrying, and says when that attempt is. Nothing is stored for it: it is
 * read off the delivery and the time now, so a screen that is drawn again
 * as the clock moves says the right thing.
 *
 * The words keep to the product's: a retry is what Durablehooks does on
 * its own, a replay is asked for by hand.
 */
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DateTime } from "effect";
import * as Format from "#lib/format";

export type DeliveryState =
  | { readonly _tag: "Delivered"; readonly attempts: number }
  | { readonly _tag: "Failed"; readonly attempts: number }
  /** Attempted, and waiting for the next attempt, at `nextAttemptAt`. */
  | {
      readonly _tag: "Retrying";
      readonly attempts: number;
      readonly nextAttemptAt: DateTime.Utc;
    }
  /**
   * Owed an attempt now: none has been made, it was replayed, or the wait
   * for its retry is over and it is about to be sent.
   */
  | { readonly _tag: "Pending"; readonly attempts: number }
  /** Stopped by hand before it settled: never attempted again. */
  | { readonly _tag: "Cancelled"; readonly attempts: number };

/** The state of `delivery` at `now`. */
export const of = (
  delivery: Pick<Delivery, "status" | "attemptCount" | "readyAt">,
  now: DateTime.Utc,
): DeliveryState => {
  const attempts = delivery.attemptCount;
  switch (delivery.status) {
    case "delivered":
      return { _tag: "Delivered", attempts };
    case "failed":
      return { _tag: "Failed", attempts };
    case "cancelled":
      return { _tag: "Cancelled", attempts };
    case "pending":
      return attempts > 0 && DateTime.isGreaterThan(delivery.readyAt, now)
        ? { _tag: "Retrying", attempts, nextAttemptAt: delivery.readyAt }
        : { _tag: "Pending", attempts };
  }
};

/** The state in one word, as a status cell shows it. */
export const label = (state: DeliveryState): string => state._tag;

/** When the next attempt is, from `now`: `next attempt in 4 min`. */
export const nextAttempt = (now: DateTime.Utc, at: DateTime.Utc): string =>
  `next attempt in ${Format.between(now, at)}`;

/**
 * The state as a delivery's own heading says it: `Delivered on attempt 2`,
 * `Failed after 10 attempts`, `Retrying`, `Pending`. When it is retrying,
 * the heading says when beside it, with `nextAttempt`.
 */
export const headline = (state: DeliveryState): string => {
  switch (state._tag) {
    case "Delivered":
      return state.attempts > 1
        ? `Delivered on attempt ${state.attempts}`
        : "Delivered";
    case "Failed":
      return state.attempts > 1
        ? `Failed after ${state.attempts} attempts`
        : "Failed";
    case "Retrying":
      return "Retrying";
    case "Pending":
      return "Pending";
    case "Cancelled":
      return "Cancelled";
  }
};

/**
 * What came after an attempt that was followed by another, and how long
 * after it ended: `tried again after 30 s`. The attempts do not say whether
 * the next one was a retry or a replay, so the words do not either, except
 * where only a replay could have followed: after a success, or for a
 * delivery a machine sends, which is never retried.
 */
export const followedBy = (
  delivery: Pick<Delivery, "via">,
  attempt: Pick<Attempt, "startedAt" | "durationMillis" | "outcome">,
  next: Pick<Attempt, "startedAt">,
): string => {
  const ended = DateTime.addDuration(
    attempt.startedAt,
    `${attempt.durationMillis} millis`,
  );
  const after = Format.between(ended, next.startedAt);
  const answered = attempt.outcome;
  const succeeded =
    answered._tag === "Responded" &&
    answered.status >= 200 &&
    answered.status < 300;
  return succeeded || delivery.via === "listen"
    ? `replayed after ${after}`
    : `tried again after ${after}`;
};

/**
 * The URL an attempt went to, when it is not where the delivery goes now:
 * its destination was given a new one since. `null` when it is the same,
 * or the attempt is older than the record of where attempts went.
 */
export const elsewhere = (
  delivery: Pick<Delivery, "url">,
  attempt: Pick<Attempt, "url">,
): string | null =>
  attempt.url !== null && attempt.url !== delivery.url ? attempt.url : null;
