/**
 * Runs Effects as `bun:test` tests, the way `@effect/vitest`'s `it.effect`
 * does for Vitest.
 *
 * `it.effect` gives the test a `TestClock` and a `TestConsole`, so time only
 * moves when the test moves it. `it.live` uses the real clock, for tests that
 * touch something outside the process. Both close the test's `Scope` when it
 * ends, so finalizers always run.
 *
 * **Example** (Controlling time)
 *
 * ```ts
 * import { expect } from "bun:test"
 * import { it } from "@durablehooks/testing/it"
 * import { Effect, Fiber } from "effect"
 * import { TestClock } from "effect/testing"
 *
 * it.effect("waits a minute", () =>
 *   Effect.gen(function* () {
 *     const fiber = yield* Effect.forkChild(Effect.sleep("1 minute"))
 *     yield* TestClock.adjust("1 minute")
 *     yield* Fiber.join(fiber)
 *     expect(true).toBe(true)
 *   }))
 * ```
 */
import { test } from "bun:test";
import { Cause, Effect, Exit, Layer, type Scope } from "effect";
import { TestClock, TestConsole } from "effect/testing";

/** What `it.effect` provides to a test. */
export type TestServices =
  TestClock.TestClock | TestConsole.TestConsole | Scope.Scope;

export interface TestOptions {
  /** Milliseconds before the test fails. Bun's default is 5 seconds. */
  readonly timeout?: number;
}

const TestEnv = Layer.mergeAll(TestConsole.layer, TestClock.layer());

/**
 * Runs the Effect to a Promise for the test runner. A failure is logged with
 * its whole cause first, because the rejection the runner prints keeps only
 * the first error.
 */
const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const exit = yield* Effect.exit(effect);
      if (Exit.isFailure(exit)) {
        yield* Effect.logError(Cause.pretty(exit.cause));
      }
      return yield* exit;
    }),
  );

const effect = <E>(
  name: string,
  body: () => Effect.Effect<void, E, TestServices>,
  options?: TestOptions,
): void =>
  test(
    name,
    () => run(body().pipe(Effect.scoped, Effect.provide(TestEnv))),
    options?.timeout,
  );

const live = <E>(
  name: string,
  body: () => Effect.Effect<void, E, Scope.Scope>,
  options?: TestOptions,
): void => test(name, () => run(body().pipe(Effect.scoped)), options?.timeout);

export const it = { effect, live } as const;
