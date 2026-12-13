/**
 * Whether sign-up is open to anyone, from `DURABLEHOOKS_SIGNUP_OPEN` as
 * deployment configuration gives it: read through `Config`, as the API and
 * admin Workers read it. Only `true` opens it; a value that is neither
 * `true` nor `false` stops the deploy rather than guess.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit } from "effect";
import * as SignUpOpen from "../src/domain/SignUpOpen.ts";

const fromEnvironment = (env: Record<string, string>) =>
  SignUpOpen.config.parse(ConfigProvider.fromEnv({ env }));

describe("SignUpOpen", () => {
  it.effect("is closed unless the setting says true", () =>
    Effect.gen(function* () {
      for (const env of [
        {},
        // GitHub gives a variable that does not exist as an empty string.
        { DURABLEHOOKS_SIGNUP_OPEN: "" },
        { DURABLEHOOKS_SIGNUP_OPEN: "  " },
        { DURABLEHOOKS_SIGNUP_OPEN: "false" },
      ]) {
        expect(yield* fromEnvironment(env)).toBe(false);
      }
    }),
  );

  it.effect("is open with true", () =>
    Effect.gen(function* () {
      expect(yield* fromEnvironment({ DURABLEHOOKS_SIGNUP_OPEN: "true" })).toBe(
        true,
      );
      expect(
        yield* fromEnvironment({ DURABLEHOOKS_SIGNUP_OPEN: " true " }),
      ).toBe(true);
    }),
  );

  it.effect(
    "any other value fails, rather than being read as open or closed",
    () =>
      Effect.gen(function* () {
        for (const text of [
          "TRUE",
          "True",
          "1",
          "yes",
          "on",
          "0",
          "no",
          "tru",
          "true,false",
          "open",
        ]) {
          const exit = yield* Effect.exit(
            fromEnvironment({ DURABLEHOOKS_SIGNUP_OPEN: text }),
          );

          expect(Exit.isFailure(exit)).toBe(true);
        }
      }),
  );
});
