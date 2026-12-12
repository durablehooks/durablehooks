/** Public setup must prove mailbox ownership, even when the operator is allowlisted. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit } from "effect";
import { requireSignIn } from "../src/SelfHostSettings.ts";

const plan = (local: boolean, env: Record<string, string>) =>
  requireSignIn(local).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env }),
    ),
    Effect.exit,
  );

it.effect(
  "only anonymous local development can start without verification mail",
  () =>
    Effect.gen(function* () {
      const anonymous = { DURABLEHOOKS_AUTH: "false" };
      expect(Exit.isSuccess(yield* plan(true, anonymous))).toBe(true);
      expect(Exit.isFailure(yield* plan(false, anonymous))).toBe(true);
      expect(Exit.isFailure(yield* plan(false, {}))).toBe(true);
      expect(
        Exit.isFailure(yield* plan(false, { DURABLEHOOKS_MAIL_FROM: " " })),
      ).toBe(true);
      expect(
        Exit.isSuccess(
          yield* plan(false, { DURABLEHOOKS_MAIL_FROM: "sender@example.test" }),
        ),
      ).toBe(true);
    }),
);
