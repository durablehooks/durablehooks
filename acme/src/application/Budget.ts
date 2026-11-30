/**
 * How many fetches to the service a tick may still make.
 *
 * Acme may run on the Workers free plan, which allows an invocation 50
 * external subrequests; a tick stays under the budget it is given
 * (`ACME_FETCH_BUDGET`, 40 by default) and leaves what it could not do to
 * the next one. Every send and every read of the API takes one first.
 */
import { Effect, Ref } from "effect";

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
