/**
 * The operators' list as a running Worker reads it: kept for 30 seconds,
 * read again after, and a read that fails is a failure, never kept and
 * never answered with the last list.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import * as CachedOperatorList from "../src/CachedOperatorList.ts";

/** A secret whose value and readability a test sets, counting its reads. */
const secret = Effect.gen(function* () {
  const value = yield* Ref.make("operator@example.test");
  const readable = yield* Ref.make(true);
  const reads = yield* Ref.make(0);
  const read = Effect.gen(function* () {
    yield* Ref.update(reads, (n) => n + 1);
    if (!(yield* Ref.get(readable))) {
      return yield* Effect.fail("the secret could not be read");
    }
    return yield* Ref.get(value);
  });
  return { value, readable, reads, read };
});

describe("CachedOperatorList", () => {
  it.effect("keeps a list for 30 seconds, then reads it again", () =>
    Effect.gen(function* () {
      const { value, reads, read } = yield* secret;
      const list = yield* CachedOperatorList.make(read);

      const first = yield* list.read;
      yield* Ref.set(value, "someone-else@example.test");
      yield* TestClock.adjust("29 seconds");
      const kept = yield* list.read;
      yield* TestClock.adjust("1 second");
      const changed = yield* list.read;

      expect([first, kept, changed]).toEqual([
        "operator@example.test",
        "operator@example.test",
        "someone-else@example.test",
      ]);
      expect(yield* Ref.get(reads)).toBe(2);
    }),
  );

  it.effect(
    "a read that fails is a PersistenceError, never the last list",
    () =>
      Effect.gen(function* () {
        const { readable, read } = yield* secret;
        const list = yield* CachedOperatorList.make(read);

        yield* list.read;
        yield* TestClock.adjust("30 seconds");
        yield* Ref.set(readable, false);
        const failed = yield* list.read.pipe(Effect.flip);

        expect(failed._tag).toBe("PersistenceError");
        expect(failed.operation).toBe("OperatorList.read");
        expect(CachedOperatorList.isUnreadable(failed)).toBe(true);
      }),
  );

  it.effect("a failure is not kept: the next question reads again", () =>
    Effect.gen(function* () {
      const { readable, reads, read } = yield* secret;
      const list = yield* CachedOperatorList.make(read);

      yield* Ref.set(readable, false);
      yield* list.read.pipe(Effect.flip);
      yield* Ref.set(readable, true);
      const recovered = yield* list.read;

      expect(recovered).toBe("operator@example.test");
      expect(yield* Ref.get(reads)).toBe(2);
    }),
  );

  it.effect("tells its own failure from any other store's", () =>
    Effect.sync(() => {
      expect(CachedOperatorList.isUnreadable(new Error("no"))).toBe(false);
      expect(
        CachedOperatorList.isUnreadable({
          _tag: "PersistenceError",
          operation: "PeopleRepository.find",
        }),
      ).toBe(false);
    }),
  );
});
