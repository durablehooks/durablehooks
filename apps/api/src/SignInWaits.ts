/**
 * The two waits of signing in a local stack under test may shorten, and a
 * deployed stage never does (`alchemy.run.ts` refuses either set there):
 *
 * - `DURABLEHOOKS_DEVICE_POLL_SECONDS`: the interval `dh login` is told to
 *   ask for its token at (RFC 8628's `interval`, whole seconds, as the
 *   protocol says it), two unless set. A local stack gives `0`, so `dh
 *   login` is told as soon as its code is approved. The sign-in system
 *   answers a client that asks sooner than this with `slow_down`, so the
 *   server's interval and what `dh` is told are always the same number.
 * - `DURABLEHOOKS_CODE_MAIL_INTERVAL`: the least time between two codes
 *   mailed to an address (`AccountMails`), a minute unless set. A local
 *   stack gives `0 millis`, so a journey that asks for a reset straight
 *   after the code that confirmed the address is mailed it at once. The
 *   hour's five, and the tries at a code (`CodeTries`), are never changed:
 *   the unit tests prove the minute with a test clock, and
 *   `accounts-mail.test.ts` deploys with the minute.
 *
 * Read in the Worker's outer Effect (`Auth.ts`), where Alchemy binds them.
 */
import * as AccountMails from "@durablehooks/tenancy/application/AccountMails";
import { Config, Effect, Option, Schema } from "effect";

/** The variable the device flow's interval is set with. */
export const devicePollSetting = "DURABLEHOOKS_DEVICE_POLL_SECONDS";

/** The variable the spacing of code mails is set with. */
export const codeMailSetting = "DURABLEHOOKS_CODE_MAIL_INTERVAL";

const PollSeconds = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
);

/** The device flow's interval, in whole seconds: two unless set. */
export const devicePollSeconds = Config.schema(
  PollSeconds,
  devicePollSetting,
).pipe(Config.withDefault(2));

/** The least time between two codes mailed to an address. */
export const codeMailInterval = Config.Duration(codeMailSetting).pipe(
  Config.withDefault(AccountMails.codeMailInterval),
);

/** Which of the two a stack sets: none, on one that may be deployed. */
export const set = Effect.gen(function* () {
  const poll = yield* Config.option(
    Config.schema(PollSeconds, devicePollSetting),
  );
  const spacing = yield* Config.option(Config.Duration(codeMailSetting));
  return [
    ...(Option.isSome(poll) ? [devicePollSetting] : []),
    ...(Option.isSome(spacing) ? [codeMailSetting] : []),
  ];
});
