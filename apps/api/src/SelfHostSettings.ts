/** Only the local, anonymous development stack may skip mailbox proof. */
import * as MailFrom from "@durablehooks/email/MailFrom";
import { Config, Effect, Option } from "effect";

export const requireSignIn = Effect.fn("SelfHostSettings.requireSignIn")(
  function* (local: boolean) {
    const auth = yield* Config.Boolean("DURABLEHOOKS_AUTH").pipe(
      Config.withDefault(true),
    );
    if (!auth && local) return;
    if (!auth)
      return yield* Effect.die(
        "Deployed self-hosted stacks require sign-in. Unset DURABLEHOOKS_AUTH=false.",
      );
    if (Option.isNone(yield* MailFrom.setting))
      return yield* Effect.die(
        "Set DURABLEHOOKS_MAIL_FROM to verify the first workspace owner's address.",
      );
  },
);
