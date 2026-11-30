/**
 * The setting that turns mail on, read through `Config` as the API Worker
 * reads it: unset and empty are no mail, an address is mail from it, and
 * anything else stops the stack.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit, Option } from "effect";
import * as MailFrom from "../src/MailFrom.ts";

const read = (env: Record<string, string>) =>
  MailFrom.setting.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env }),
    ),
  );

describe("MailFrom", () => {
  it.effect("unset or empty is no mail", () =>
    Effect.gen(function* () {
      expect(yield* read({})).toEqual(Option.none());
      // GitHub passes a repository variable that does not exist as "".
      expect(yield* read({ DURABLEHOOKS_MAIL_FROM: "" })).toEqual(
        Option.none(),
      );
      expect(yield* read({ DURABLEHOOKS_MAIL_FROM: "  " })).toEqual(
        Option.none(),
      );
    }),
  );

  it.effect("an address is mail from it", () =>
    Effect.gen(function* () {
      expect(
        yield* read({ DURABLEHOOKS_MAIL_FROM: " noreply@mail.example.com " }),
      ).toEqual(Option.some("noreply@mail.example.com"));
    }),
  );

  it.effect("anything else stops the stack, and says why", () =>
    Effect.gen(function* () {
      for (const value of [
        "noreply",
        "noreply@localhost",
        "Durablehooks <noreply@mail.example.com>",
        "no reply@mail.example.com",
        "a@b@mail.example.com",
      ]) {
        const exit = yield* Effect.exit(
          read({ DURABLEHOOKS_MAIL_FROM: value }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain(
          "DURABLEHOOKS_MAIL_FROM is not an email address",
        );
      }
    }),
  );
});
