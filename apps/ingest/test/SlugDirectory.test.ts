/**
 * How long an isolate remembers what a slug names: a hit for minutes, a
 * miss for seconds, a failure not at all, and a slug forgotten until it is
 * asked for again.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Duration, Effect, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import * as SlugDirectory from "../src/SlugDirectory.ts";

const slug = EnvironmentSlug.make("hkfz4yvz2brk");
const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

/** A directory whose answers the test sets, counting how often it is asked. */
const directory = (
  initial: Effect.Effect<Option.Option<EnvironmentId>, PersistenceError>,
) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make(0);
    const answer = yield* Ref.make(initial);
    const { find: environmentAt, forget } = yield* SlugDirectory.make(() =>
      Ref.update(asked, (n) => n + 1).pipe(
        Effect.andThen(Ref.get(answer)),
        Effect.flatten,
      ),
    );
    return { environmentAt, forget, asked, answer };
  });

const failed = Effect.fail(
  new PersistenceError({
    operation: "EnvironmentRepository.findBySlug",
    cause: new Error("D1 DB is overloaded"),
  }),
);

describe("SlugDirectory", () => {
  it.effect("a hit is remembered for five minutes", () =>
    Effect.gen(function* () {
      const { environmentAt, asked } = yield* directory(
        Effect.succeed(Option.some(environmentId)),
      );

      expect(yield* environmentAt(slug)).toEqual(Option.some(environmentId));
      yield* TestClock.adjust(
        Duration.subtract(SlugDirectory.rememberHit, Duration.seconds(1)),
      );
      yield* environmentAt(slug);
      expect(yield* Ref.get(asked)).toBe(1);

      yield* TestClock.adjust(Duration.seconds(1));
      yield* environmentAt(slug);
      expect(yield* Ref.get(asked)).toBe(2);
    }),
  );

  it.effect("a miss is remembered for ten seconds, then asked again", () =>
    Effect.gen(function* () {
      const { environmentAt, asked, answer } = yield* directory(
        Effect.succeed(Option.none()),
      );

      expect(yield* environmentAt(slug)).toEqual(Option.none());
      yield* TestClock.adjust(Duration.seconds(9));
      expect(yield* environmentAt(slug)).toEqual(Option.none());
      expect(yield* Ref.get(asked)).toBe(1);

      // The environment is created meanwhile.
      yield* Ref.set(answer, Effect.succeed(Option.some(environmentId)));
      yield* TestClock.adjust(Duration.seconds(1));
      expect(yield* environmentAt(slug)).toEqual(Option.some(environmentId));
      expect(yield* Ref.get(asked)).toBe(2);
    }),
  );

  it.effect("a failure is not remembered: the next webhook asks again", () =>
    Effect.gen(function* () {
      const { environmentAt, asked, answer } = yield* directory(failed);

      const error = yield* Effect.flip(environmentAt(slug));
      expect(error._tag).toBe("PersistenceError");

      yield* Ref.set(answer, Effect.succeed(Option.some(environmentId)));
      expect(yield* environmentAt(slug)).toEqual(Option.some(environmentId));
      expect(yield* Ref.get(asked)).toBe(2);
    }),
  );

  it.effect(
    "a slug forgotten is asked of the directory again at once: its environment was deleted",
    () =>
      Effect.gen(function* () {
        const { environmentAt, forget, asked, answer } = yield* directory(
          Effect.succeed(Option.some(environmentId)),
        );

        expect(yield* environmentAt(slug)).toEqual(Option.some(environmentId));
        // Deleted: the directory no longer has it.
        yield* Ref.set(answer, Effect.succeed(Option.none()));
        expect(yield* environmentAt(slug)).toEqual(Option.some(environmentId));

        yield* forget(slug);
        expect(yield* environmentAt(slug)).toEqual(Option.none());
        expect(yield* Ref.get(asked)).toBe(2);
      }),
  );
});
