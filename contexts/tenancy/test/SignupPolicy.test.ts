/**
 * Who may sign up, from the allowlist as deployment configuration gives it:
 * read through `Config`, as the API Worker reads it.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Config, ConfigProvider, Effect, Exit, Schema } from "effect";
import { SignupAllowlist, SignupPolicy } from "../src/domain/SignupPolicy.ts";

const fromEnvironment = (env: Record<string, string>) =>
  Config.schema(SignupAllowlist, "DURABLEHOOKS_SIGNUP_ALLOWLIST")
    .pipe(Config.withDefault(SignupPolicy.closed))
    .parse(ConfigProvider.fromEnv({ env }));

describe("SignupPolicy", () => {
  it.effect("allows the addresses on the list, whatever their case", () =>
    Effect.gen(function* () {
      const policy = yield* fromEnvironment({
        DURABLEHOOKS_SIGNUP_ALLOWLIST: " Mara@Example.com, tomas@example.com ,",
      });

      expect([...policy.allowed]).toEqual([
        "mara@example.com",
        "tomas@example.com",
      ]);
      expect(policy.allows("mara@example.com")).toBe(true);
      expect(policy.allows("TOMAS@EXAMPLE.COM")).toBe(true);
      expect(policy.allows(" mara@example.com ")).toBe(true);
      expect(policy.allows("someone@example.com")).toBe(false);
      expect(policy.allows("mara@example.co")).toBe(false);
    }),
  );

  it.effect("with no list, or an empty one, nobody may sign up", () =>
    Effect.gen(function* () {
      for (const env of [
        {},
        { DURABLEHOOKS_SIGNUP_ALLOWLIST: "" },
        { DURABLEHOOKS_SIGNUP_ALLOWLIST: " , " },
      ]) {
        const policy = yield* fromEnvironment(env);

        expect(policy.allowed.size).toBe(0);
        expect(policy.allows("mara@example.com")).toBe(false);
        expect(policy.allows("")).toBe(false);
      }
    }),
  );

  it.effect(
    "an entry that is not an address fails, rather than being skipped",
    () =>
      Effect.gen(function* () {
        for (const text of [
          "mara@example.com; tomas@example.com",
          "mara",
          "mara example.com",
        ]) {
          const exit = yield* Effect.exit(
            fromEnvironment({ DURABLEHOOKS_SIGNUP_ALLOWLIST: text }),
          );

          expect(Exit.isFailure(exit)).toBe(true);
        }
      }),
  );

  it.effect("encodes back to the list it was read from", () =>
    Effect.sync(() => {
      const policy = Schema.decodeUnknownSync(SignupAllowlist)(
        "a@example.com,b@example.com",
      );

      expect(Schema.encodeSync(SignupAllowlist)(policy)).toBe(
        "a@example.com,b@example.com",
      );
    }),
  );
});
