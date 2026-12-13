/** Each component's evidence is scoped to its own check. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { probe } from "../../src/worker/Status.ts";
it.effect("missing evidence never becomes a successful status", () =>
  Effect.gen(function* () {
    expect(
      yield* Effect.all(
        [
          probe(Effect.succeed(true)),
          probe(Effect.succeed(false)),
          probe(Effect.fail("private diagnostic")),
        ],
        { concurrency: "unbounded" },
      ),
    ).toEqual(["Responding", "Check failed", "Unknown"]);
  }),
);
