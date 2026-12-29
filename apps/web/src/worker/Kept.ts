/**
 * A value an isolate works out once and keeps, for as long as it lives.
 *
 * Only a finished value is shared. A request that finds none does the work
 * itself, though another may be doing the same: workerd cancels a request
 * left waiting on work another request started, and its sender sees a 500
 * (docs/pitfalls.md, "A request never waits on work another request
 * started"). `Effect.cached` makes the second request wait, so it is
 * refused in code a Worker runs (`workers/no-shared-work`).
 *
 * Work that fails, dies or is interrupted keeps nothing: the next request
 * tries again.
 */
import { Effect, Option } from "effect";

export const make = <A, E, R>(
  work: Effect.Effect<A, E, R>,
): Effect.Effect<Effect.Effect<A, E, R>> =>
  Effect.sync(() => {
    let kept = Option.none<A>();
    return Effect.suspend(() =>
      Option.match(kept, {
        onSome: Effect.succeed,
        onNone: () =>
          Effect.tap(work, (value) =>
            Effect.sync(() => {
              kept = Option.some(value);
            }),
          ),
      }),
    );
  });
