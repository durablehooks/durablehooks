/**
 * When a delivery that failed is tried again: a fixed list of waits, one
 * before each retry, the same for everyone. The list is not in the config
 * file; a deployment may replace it (`RetryPolicy`), which is how tests get
 * waits of seconds instead of hours.
 *
 * Each wait is lengthened by up to a tenth, at random, so deliveries that
 * failed together (a destination that was down for a minute) do not all
 * come back at the same moment. A wait is never shortened: the schedule
 * promises a destination at least that much rest.
 */
import { Duration, Option, Schema, SchemaGetter } from "effect";

/**
 * The waits before each retry: ten attempts in just under 24 hours, the
 * first retries soon (a deploy, a blip) and the last ones hours apart (an
 * outage).
 */
export const defaultWaits: ReadonlyArray<Duration.Duration> = [
  Duration.seconds(30),
  Duration.minutes(2),
  Duration.minutes(10),
  Duration.minutes(30),
  Duration.hours(1),
  Duration.hours(2),
  Duration.hours(4),
  Duration.hours(8),
  Duration.hours(8),
];

/** The most a wait is lengthened by, as a share of it. */
export const maxJitter = 0.1;

/**
 * The wait before the next retry of a delivery that has been retried
 * `retries` times already, or `None` when the schedule is used up.
 */
export const waitBefore = (
  waits: ReadonlyArray<Duration.Duration>,
  retries: number,
): Option.Option<Duration.Duration> => Option.fromNullishOr(waits[retries]);

/**
 * A wait lengthened by jitter. `draw` is a number in [0, 1), drawn by the
 * caller, so this stays pure: 0 leaves the wait as it is, and nothing
 * reaches a whole `maxJitter` more. Whole milliseconds, as times are stored.
 */
export const jittered = (
  wait: Duration.Duration,
  draw: number,
): Duration.Duration => {
  const millis = Duration.toMillis(wait);
  const share = Math.min(Math.max(draw, 0), 1) * maxJitter;
  return Duration.millis(millis + Math.floor(millis * share));
};

/** One wait as the deployment setting writes it: whole seconds, at least 1. */
const WaitSeconds = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);

/**
 * The deployment setting's form: whole seconds, separated by commas
 * (`30,120,600`). Empty is a schedule with no retries.
 */
export const WaitsFromString = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(WaitSeconds), {
    decode: SchemaGetter.transform((text: string) =>
      text
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== ""),
    ),
    encode: SchemaGetter.transform((parts: ReadonlyArray<string>) =>
      parts.join(","),
    ),
  }),
);

/** Waits in seconds, as the setting gives them, as durations. */
export const fromSeconds = (
  seconds: ReadonlyArray<number>,
): ReadonlyArray<Duration.Duration> => seconds.map(Duration.seconds);
