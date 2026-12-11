/**
 * The two settings, read as a Worker reads them: billing off unless asked
 * for, and off with sign-in off whatever it says; Free's allowance as sold
 * unless a positive whole number replaces it, and anything else refused.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit } from "effect";
import * as BillingSettings from "../src/domain/BillingSettings.ts";
import * as Plan from "../src/domain/Plan.ts";

const provider = (env: Record<string, string>) =>
  ConfigProvider.fromEnv({ env });

describe("BillingSettings", () => {
  it.effect("billing is off unless asked for, and off with sign-in off", () =>
    Effect.gen(function* () {
      const enabled = (env: Record<string, string>) =>
        BillingSettings.enabled.parse(provider(env));

      expect(yield* enabled({})).toBe(false);
      expect(yield* enabled({ DURABLEHOOKS_BILLING: "true" })).toBe(true);
      expect(
        yield* enabled({
          DURABLEHOOKS_BILLING: "true",
          DURABLEHOOKS_AUTH: "false",
        }),
      ).toBe(false);
      expect(
        yield* enabled({
          DURABLEHOOKS_BILLING: "false",
          DURABLEHOOKS_AUTH: "true",
        }),
      ).toBe(false);
    }),
  );

  it.effect(
    "Free's allowance is replaced only by a positive whole number",
    () =>
      Effect.gen(function* () {
        const catalog = (env: Record<string, string>) =>
          BillingSettings.catalog.parse(provider(env));

        expect(yield* catalog({})).toBe(Plan.Catalog.standard);
        expect(
          (yield* catalog({ DURABLEHOOKS_FREE_ALLOWANCE: "5" })).free.allowance,
        ).toBe(5);
        for (const refused of ["0", "-1", "2.5", "lots"]) {
          const exit = yield* Effect.exit(
            catalog({ DURABLEHOOKS_FREE_ALLOWANCE: refused }),
          );
          expect(Exit.isFailure(exit)).toBe(true);
        }
      }),
  );
});
