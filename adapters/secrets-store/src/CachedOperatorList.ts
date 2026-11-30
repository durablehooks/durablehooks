/**
 * `OperatorList` as a running Worker reads it: through a cache that keeps
 * a list it read for 30 seconds. A change made in Cloudflare is seen within
 * that, with no deploy. Requests that find the list stale at the same
 * moment each read the secret, so an isolate can read it more than once
 * in 30 seconds; the bound on how stale the list is still holds.
 *
 * The cache is the Worker's own, built once where the Worker is built, so
 * it lasts as long as the isolate. Each request that finds it stale reads
 * the secret itself, rather than wait on another request's read: workerd
 * does not let one request finish I/O that another started.
 *
 * A read that fails is never kept and never answered with the last list:
 * the caller gets the failure, as a `PersistenceError`, and lets nobody in
 * on it. The next question reads again.
 */
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Clock, Duration, Effect, Option, Predicate, Ref } from "effect";

/** How long a list that was read is kept. */
export const keptFor = Duration.seconds(30);

/** The port method a failure names. */
const operation = "OperatorList.read";

/**
 * Whether a failure is the operators' list that could not be read: for an
 * entry point deciding to answer "try again" (503).
 */
export const isUnreadable = (error: unknown): boolean =>
  Predicate.isTagged(error, "PersistenceError") &&
  (error as PersistenceError).operation === operation;

/** The list from `read`, kept for `keptFor` after each read that worked. */
export const make = <E>(
  read: Effect.Effect<string, E>,
): Effect.Effect<OperatorList["Service"]> =>
  Effect.gen(function* () {
    const kept = yield* Ref.make(
      Option.none<{ readonly text: string; readonly until: number }>(),
    );

    const cached = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const current = yield* Ref.get(kept);
      if (Option.isSome(current) && now < current.value.until) {
        return current.value.text;
      }
      const text = yield* read;
      yield* Ref.set(
        kept,
        Option.some({ text, until: now + Duration.toMillis(keptFor) }),
      );
      return text;
    }).pipe(
      Effect.mapError((cause) => new PersistenceError({ operation, cause })),
      Effect.withSpan(operation),
    );

    return OperatorList.of({ read: cached });
  });
