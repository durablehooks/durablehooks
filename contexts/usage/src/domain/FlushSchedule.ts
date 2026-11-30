/**
 * When an environment reports its usage, and what a report holds: the
 * rules `Metering` runs on, with no storage and no clock of their own.
 *
 * A count asks for a report no later than the flush interval after it, so
 * the ledger is at most that far behind. A report sent and not confirmed is
 * sent again after a wait that doubles with each send nobody confirmed, up
 * to a cap, so a ledger that is down is asked less and less often and
 * still within the cap once it is back. The queue is not what makes
 * delivery sure: this re-sending is (docs/usage.md, "When an hour is done").
 */
import { DateTime, Duration, Schema } from "effect";
import type { FlushState } from "./FlushState.ts";
import type { MeterHour } from "./MeterHour.ts";

export interface FlushSchedule {
  /** The longest a count waits before it is reported. */
  readonly interval: Duration.Duration;
  /** The wait before unconfirmed hours are sent again, the first time. */
  readonly resendAfter: Duration.Duration;
  /** The longest that wait grows to as it doubles. */
  readonly resendCap: Duration.Duration;
  /** The most hours one report holds: a week of them. */
  readonly maxHoursPerReport: number;
}

/** The schedule a deployment runs on unless it is given another. */
export const defaults: FlushSchedule = {
  interval: Duration.minutes(5),
  resendAfter: Duration.minutes(10),
  resendCap: Duration.hours(1),
  maxHoursPerReport: 168,
};

/**
 * The deployment setting `DURABLEHOOKS_USAGE_FLUSH_SECONDS`: the flush
 * interval in whole seconds, at least 1.
 */
export const IntervalSecondsFromString = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);

/**
 * The schedule for a deployment that sets its own interval. The waits to
 * send again keep the default's proportions to it (two intervals, growing
 * to twelve), so a test that reports every second also sends again within
 * seconds, not ten minutes.
 */
export const fromIntervalSeconds = (seconds: number): FlushSchedule => ({
  ...defaults,
  interval: Duration.seconds(seconds),
  resendAfter: Duration.seconds(seconds * 2),
  resendCap: Duration.seconds(seconds * 12),
});

/**
 * How soon to report again when a report could not hold every hour that
 * was waiting to go: at once, give or take, without spinning in one call.
 */
export const soon = Duration.seconds(1);

/**
 * The wait before sending again, after this many reports nobody confirmed:
 * `resendAfter` for the first, doubling with each after it, never past
 * `resendCap`.
 */
export const resendWait = (
  schedule: FlushSchedule,
  unconfirmedSends: number,
): Duration.Duration => {
  const doublings = Math.max(0, unconfirmedSends - 1);
  const wait = Duration.toMillis(schedule.resendAfter) * 2 ** doublings;
  return Duration.min(Duration.millis(wait), schedule.resendCap);
};

/**
 * When unsettled hours are next to be sent again: the end of the wait since
 * the last report, or `null` if none was ever sent, which means now.
 */
export const resendAt = (
  schedule: FlushSchedule,
  state: FlushState,
): DateTime.Utc | null =>
  state.lastSentAt === null
    ? null
    : DateTime.addDuration(
        state.lastSentAt,
        resendWait(schedule, state.unconfirmedSends),
      );

/** Whether unsettled hours are to be sent again at `now`. */
export const resendIsDue = (
  schedule: FlushSchedule,
  state: FlushState,
  now: DateTime.Utc,
): boolean => {
  const at = resendAt(schedule, state);
  return at === null || DateTime.isLessThanOrEqualTo(at, now);
};

/**
 * The hours one report is to hold, oldest first, or none if nothing needs
 * sending.
 *
 * `unsettled` and `unsent` are the oldest of each, up to the most a report
 * holds. An hour needs sending if it was counted since it was last sent,
 * or it is unsettled and the wait to send again is over. When something
 * needs sending, the report holds the oldest unsettled hours, not only
 * those: the ones waiting for a confirmation go along for nothing. Only
 * when the hours counted since are beyond the oldest unsettled that fit
 * (more are unsettled than a report holds) does it hold those instead, so
 * every hour is sent in turn and none waits behind a full report for ever.
 */
export const toSend = (input: {
  readonly unsettled: ReadonlyArray<MeterHour>;
  readonly unsent: ReadonlyArray<MeterHour>;
  readonly resendIsDue: boolean;
}): ReadonlyArray<MeterHour> => {
  if (input.unsettled.length === 0) {
    return [];
  }
  if (input.resendIsDue) {
    return input.unsettled;
  }
  if (input.unsent.length === 0) {
    return [];
  }
  const inOldest = new Set(
    input.unsettled.map((row) => DateTime.toEpochMillis(row.hour)),
  );
  return input.unsent.every((row) =>
    inOldest.has(DateTime.toEpochMillis(row.hour)),
  )
    ? input.unsettled
    : input.unsent;
};
