/**
 * What an isolate keeps between requests: a finished value, and never a
 * wait on another request's work.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Exit, Fiber } from "effect";
import * as Kept from "../../src/worker/Kept.ts";

describe("a value kept for the isolate", () => {
  it.effect("a request does not wait on one still doing the work", () =>
    Effect.gen(function* () {
      let calls = 0;
      const read = yield* Kept.make(
        Effect.suspend(() =>
          ++calls === 1 ? Effect.never : Effect.succeed("rendered"),
        ),
      );
      const stuck = yield* Effect.forkChild(read, { startImmediately: true });

      expect(yield* read).toBe("rendered");
      yield* Fiber.interrupt(stuck);
      expect(yield* read).toBe("rendered");
      expect(calls).toBe(2);
    }),
  );

  it.effect(
    "work that dies is not kept, and the next request tries again",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const read = yield* Kept.make(
          Effect.suspend(() =>
            ++calls === 1 ? Effect.die("broken") : Effect.succeed("rendered"),
          ),
        );

        expect(Exit.isFailure(yield* Effect.exit(read))).toBe(true);
        expect(yield* read).toBe("rendered");
        expect(yield* read).toBe("rendered");
        expect(calls).toBe(2);
      }),
  );
});
