/**
 * The two schedules a deployment may give the environment object in place
 * of its own: the waits before each retry (`DURABLEHOOKS_RETRY_SECONDS`)
 * and the usage flush interval (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`), both in
 * seconds as `SecondsFromString` reads them.
 *
 * The object reads them in its outer Effect, where Alchemy binds what is
 * read to the deployed Worker (`EnvironmentLive.ts`). The stack reads them
 * too, to refuse a wait under a second anywhere but a local stack
 * (`alchemy.run.ts`): a local stack under test runs every wait at a few
 * milliseconds, so no test waits on the clock, and a deployed one that did
 * would hammer a failing destination and the ledger.
 */
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import * as FlushSchedule from "@durablehooks/usage/domain/FlushSchedule";
import { Config, Duration, Effect, Option } from "effect";

/** The variable that replaces the retry schedule. */
export const retrySetting = "DURABLEHOOKS_RETRY_SECONDS";

/** The variable that replaces the usage flush interval. */
export const flushSetting = "DURABLEHOOKS_USAGE_FLUSH_SECONDS";

/** The deployment's retry waits, if it sets them. */
export const retryWaits = Config.schema(
  RetrySchedule.WaitsFromString,
  retrySetting,
).pipe(Config.option);

/** The deployment's flush interval, if it sets one. */
export const flushInterval = Config.schema(
  FlushSchedule.IntervalFromString,
  flushSetting,
).pipe(Config.option);

const underASecond = (wait: Duration.Duration) =>
  Duration.isLessThan(wait, Duration.seconds(1));

/**
 * The settings that give a wait under a second, by name: none, on a stack
 * that may be deployed.
 */
export const underASecondSet = Effect.gen(function* () {
  const retries = yield* retryWaits;
  const flush = yield* flushInterval;
  return [
    ...(Option.exists(retries, (waits) => waits.some(underASecond))
      ? [retrySetting]
      : []),
    ...(Option.exists(flush, underASecond) ? [flushSetting] : []),
  ];
});
