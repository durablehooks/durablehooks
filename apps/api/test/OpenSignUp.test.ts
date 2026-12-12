/**
 * Open sign-up is read where the API Worker is built, and only a
 * deployment that confirms every address by mail may have it: anyone may
 * then sign up, and a code to the mailbox is what stands between an
 * address and an account's session.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit } from "effect";
import * as OpenSignUp from "../src/OpenSignUp.ts";

const plan = (mail: boolean, env: Record<string, string>) =>
  OpenSignUp.read(mail).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env }),
    ),
    Effect.exit,
  );

it.effect("is closed unless the deployment says true", () =>
  Effect.gen(function* () {
    for (const mail of [true, false]) {
      expect(yield* plan(mail, {})).toEqual(Exit.succeed(false));
      expect(yield* plan(mail, { DURABLEHOOKS_SIGNUP_OPEN: "false" })).toEqual(
        Exit.succeed(false),
      );
    }
  }),
);

it.effect("opens with mail to confirm each address", () =>
  Effect.gen(function* () {
    expect(yield* plan(true, { DURABLEHOOKS_SIGNUP_OPEN: "true" })).toEqual(
      Exit.succeed(true),
    );
  }),
);

it.effect(
  "stops the stack rather than open sign-up with no mail, or with a value it cannot read",
  () =>
    Effect.gen(function* () {
      expect(
        Exit.isFailure(
          yield* plan(false, { DURABLEHOOKS_SIGNUP_OPEN: "true" }),
        ),
      ).toBe(true);
      expect(
        Exit.isFailure(yield* plan(true, { DURABLEHOOKS_SIGNUP_OPEN: "yes" })),
      ).toBe(true);
    }),
);
