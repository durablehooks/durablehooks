/**
 * Tries at a code, at most fifteen an hour to an address, run for real
 * against SQLite in memory: the sixteenth within the hour is refused with
 * the seconds left in it, however the address is written; another address
 * is counted apart; the hour ending starts the count again; and a refused
 * try is still counted, so asking again within the hour stays refused.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import {
  CodeTries,
  CodeTriesUsed,
  codeTriesAnHour,
} from "@durablehooks/tenancy/application/CodeTries";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as CodeTryRepositoryD1 from "../src/CodeTryRepositoryD1.ts";
import { TestDatabase } from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);

const TestLayer = CodeTries.layer.pipe(
  Layer.provide(CodeTryRepositoryD1.layer),
  Layer.provide(TestDatabase),
);

/** Takes `n` tries for `address`, a second apart, and says how each went. */
const take = (address: string, n: number) =>
  Effect.gen(function* () {
    const tries = yield* CodeTries;
    const answers: Array<"taken" | number> = [];
    for (let i = 0; i < n; i++) {
      answers.push(
        yield* tries.take(address).pipe(
          Effect.as("taken" as const),
          Effect.catchTag("CodeTriesUsed", (used) =>
            Effect.succeed(used.retryAfter),
          ),
        ),
      );
      yield* TestClock.adjust("1 second");
    }
    return answers;
  });

describe("Code tries", () => {
  it.effect("are fifteen an hour: five codes' three tries", () =>
    Effect.sync(() => {
      expect(codeTriesAnHour).toBe(15);
    }),
  );

  it.effect(
    "refuses the sixteenth within the hour, with the seconds left in it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        const answers = yield* take("mara@example.com", 16);
        expect(answers.slice(0, 15)).toEqual(Array(15).fill("taken"));
        // Fifteen seconds of the hour have gone.
        expect(answers[15]).toBe(3600 - 15);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("counts an address however it is written", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* take("mara@example.com", 10);
      const answers = yield* take(" Mara@Example.COM ", 6);
      expect(answers.slice(0, 5)).toEqual(Array(5).fill("taken"));
      expect(typeof answers[5]).toBe("number");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("counts each address apart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* take("mara@example.com", 16);
      const other = yield* take("jo@example.com", 15);
      expect(other).toEqual(Array(15).fill("taken"));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("counts a refused try, and starts again when the hour ends", () =>
    Effect.gen(function* () {
      const tries = yield* CodeTries;
      yield* TestClock.setTime(start);
      yield* take("mara@example.com", 20);
      // Still refused at the end of the hour that began with the first.
      yield* TestClock.setTime(start + 59 * 60_000);
      const late = yield* Effect.flip(tries.take("mara@example.com"));
      expect(late).toEqual(new CodeTriesUsed({ retryAfter: 60 }));

      yield* TestClock.setTime(start + 60 * 60_000);
      const answers = yield* take("mara@example.com", 16);
      expect(answers.slice(0, 15)).toEqual(Array(15).fill("taken"));
      expect(typeof answers[15]).toBe("number");
    }).pipe(Effect.provide(TestLayer)),
  );
});
