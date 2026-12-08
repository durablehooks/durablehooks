/**
 * An expected failure in the integration layer: a test whose expectations
 * are right and which the product does not meet yet, as the end-to-end
 * layer's `failing` journeys are (`e2e/support/Journey.ts`).
 *
 *   test("...", Effect.gen(function* () { ...; yield* gap(() => expect(...)) })
 *     .pipe(failing("what the product does instead")), timeout)
 *
 * Bun's `test.failing` would pass a test that fails any way at all, and
 * Alchemy's test API does not offer it. So only the expectation the
 * product does not meet is wrapped in `gap`, and the test passes only
 * while that fails. It fails if it passes (the product has caught up:
 * remove `failing` and the `gap`), and if it fails any other way (a step
 * that sets it up, a timeout), so a broken test cannot hide behind the
 * mark.
 */
import { Cause, Console, Effect } from "effect";

/** A `gap`'s expectation, which failed. */
class KnownGap extends Error {
  constructor(failed: unknown) {
    super(
      `A known gap failed. If the test is not marked \`failing\`, the product has gone back on it:\n${
        failed instanceof Error ? failed.message : String(failed)
      }`,
    );
  }
}

/**
 * The expectation a test marked `failing` is waiting for the product to
 * meet: the one place its failure is the expected one. Give it only the
 * `expect`, so nothing else it throws is taken for the gap.
 */
export const gap = (expectation: () => void): Effect.Effect<void> =>
  Effect.sync(() => {
    try {
      expectation();
    } catch (error) {
      throw new KnownGap(error);
    }
  });

/** Turns a test into its expected failure, `reason` being what happens instead. */
export const failing =
  (reason: string) =>
  <E, R>(self: Effect.Effect<void, E, R>): Effect.Effect<void, E, R> =>
    Effect.matchCauseEffect(self, {
      onSuccess: () =>
        Effect.die(
          new Error(
            `Marked failing (${reason}), and it passed. The product now does this: remove \`failing\` and the \`gap\`.`,
          ),
        ),
      onFailure: (cause) =>
        Cause.squash(cause) instanceof KnownGap
          ? Console.warn(`Expected failure: ${reason}`)
          : Effect.failCause(cause),
    });
