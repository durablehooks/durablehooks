/**
 * How many fetches to the service a tick, or a run, may still make.
 *
 * Acme may run on the Workers free plan, which allows an invocation 50
 * external subrequests; a tick or a run stays under the budget it is given
 * (`ACME_FETCH_BUDGET`, 40 by default). A tick leaves what it could not
 * check to the next one; a run says what it could not send. Every send and
 * every read of the API takes one first.
 */
import { Effect, Ref, Schema } from "effect";

export interface Budget {
  /** Takes one fetch, if any is left. */
  readonly take: Effect.Effect<boolean>;
  /** How many have been taken. */
  readonly spent: Effect.Effect<number>;
  /** How many are left. */
  readonly left: Effect.Effect<number>;
}

export const make = (limit: number): Effect.Effect<Budget> =>
  Effect.map(Ref.make(0), (taken) => ({
    take: Ref.modify(taken, (count) =>
      count < limit ? [true, count + 1] : [false, count],
    ),
    spent: Ref.get(taken),
    left: Effect.map(Ref.get(taken), (count) => Math.max(0, limit - count)),
  }));

/**
 * The smallest budget a run can send with: two fetches confirm the routing
 * (read and apply), two learn where to send, and at least four are left to
 * send with. A tick, which only checks, can do with less.
 */
export const minimumFetchBudget = 8;

/** `ACME_FETCH_BUDGET` as it is written: a whole number, at least the minimum. */
export const FetchBudgetFromString = Schema.NumberFromString.pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(minimumFetchBudget)),
  ),
);
