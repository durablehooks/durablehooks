/**
 * A wait as a deployment setting writes it: seconds, decimals allowed
 * (`30`, `0.02`), read as a `Duration`. The retry schedule
 * (`DURABLEHOOKS_RETRY_SECONDS`) and the usage flush interval
 * (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`) are written this way.
 *
 * Times are stored in whole milliseconds, so a wait is rounded to one and
 * must be at least one: a setting that rounds to nothing is refused rather
 * than read as no wait at all. A deployed stage keeps to whole seconds and
 * more (`alchemy.run.ts` refuses less); a local stack under test waits a
 * few milliseconds, so nothing there waits on the clock.
 */
import { Duration, Schema, SchemaGetter } from "effect";

/** The shortest wait a setting may give: one millisecond. */
const shortest = 0.001;

export const SecondsFromString = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(shortest))),
  Schema.decodeTo(Schema.Duration, {
    decode: SchemaGetter.transform((seconds: number) =>
      Duration.millis(Math.round(seconds * 1000)),
    ),
    encode: SchemaGetter.transform(
      (wait: Duration.Duration) => Duration.toMillis(wait) / 1000,
    ),
  }),
);
