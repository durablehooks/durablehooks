/**
 * A store that could not answer for now is a 503; one that failed for good
 * is a defect, which the API answers with 500; anything else is left as it
 * was.
 */
import { describe, expect } from "bun:test";
import { ControlDatabaseUnavailable } from "@durablehooks/d1/TransientFailure";
import { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { Cause, Effect, Exit } from "effect";
import { unavailable } from "../src/Unavailable.ts";

const refused = new ControlDatabaseUnavailable({
  message: "The control database could not run a statement. Try again.",
  transience: "NotApplied",
  attempts: 6,
  cause: new Error("D1_ERROR: D1 DB is overloaded. Too many requests queued."),
});

/** How the call ends once `unavailable` has had its say. */
const ending = (error: unknown) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(unavailable(Effect.fail(error)));
    if (Exit.isSuccess(exit)) return "succeeded";
    const failure = Cause.findErrorOption(exit.cause);
    if (failure._tag === "Some") {
      return `failed with ${(failure.value as { _tag: string })._tag}`;
    }
    return Cause.hasDies(exit.cause) ? "died" : "other";
  });

describe("unavailable", () => {
  it.effect("an object that could not be reached is a 503", () =>
    Effect.gen(function* () {
      expect(
        yield* ending(
          new EnvironmentUnreachable({
            environmentId: "env_x",
            cause: new Error("Network connection lost."),
          }),
        ),
      ).toBe("failed with ServiceUnavailable");
    }),
  );

  it.effect("the control database, refusing after its retries, is a 503", () =>
    Effect.gen(function* () {
      expect(
        yield* ending(
          new PersistenceError({
            operation: "ApiKeyRepository.findByHash",
            // Drizzle wraps what the driver threw in a query error.
            cause: new Error("Failed query", { cause: refused }),
          }),
        ),
      ).toBe("failed with ServiceUnavailable");
    }),
  );

  it.effect("a store that refused the request for good is a defect", () =>
    Effect.gen(function* () {
      expect(
        yield* ending(
          new PersistenceError({
            operation: "EnvironmentRepository.add",
            cause: new Error("UNIQUE constraint failed: environments.slug"),
          }),
        ),
      ).toBe("died");
    }),
  );

  it.effect(
    "an object's own storage failing is a defect, its cause being plain data",
    () =>
      Effect.gen(function* () {
        expect(
          yield* ending(
            new PersistenceError({
              operation: "DeliveryRepository.page",
              cause: { name: "Error", message: "SQLITE_CORRUPT" },
            }),
          ),
        ).toBe("died");
      }),
  );

  it.effect("any other error is left as it was", () =>
    Effect.gen(function* () {
      expect(yield* ending(new Forbidden({ message: "Not yours." }))).toBe(
        "failed with Forbidden",
      );
    }),
  );
});
