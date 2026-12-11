/**
 * When an environment reports its usage, and what a report holds: the
 * rules `Metering` runs on, with no storage and no clock of their own.
 *
 * A count asks for a report no later than the flush interval after it, so
 * the ledger is at most that far behind. A report sent and not confirmed is
 * sent again after a wait that doubles with each send nobody confirmed, up
 * to a cap, so a ledger that is down is asked less and less often and
 * still within the cap once it is back. Each hour's wait runs from when it
 * was itself last sent, so an hour nobody confirmed is sent again within
 * the cap whatever else is sent meanwhile. The queue is not what makes
 * delivery sure: this re-sending is (docs/usage.md, "When an hour is done").
 */
import { SecondsFromString } from "@durablehooks/kernel/SecondsFromString";
import { DateTime, Duration } from "effect";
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
 * interval in seconds, as `SecondsFromString` reads it, so a local stack's
 * may be a fraction of one (`0.05`).
 */
export const IntervalFromString = SecondsFromString;

/**
 * The schedule for a deployment that sets its own interval. The waits to
 * send again keep the default's proportions to it (two intervals, growing
 * to twelve), so a test that reports every few milliseconds also sends
 * again within them, not ten minutes later.
 */
export const fromInterval = (interval: Duration.Duration): FlushSchedule => ({
  ...defaults,
  interval,
  resendAfter: Duration.times(interval, 2),
  resendCap: Duration.times(interval, 12),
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
 * The latest an hour may have been sent and be due to go again at `now`:
 * the start of the wait that ends now. Each hour's wait runs from when it
 * was itself last sent, whatever was sent meanwhile, so no hour is put off
 * by newer ones; only the wait's length is the object's.
 */
export const resendCutoff = (
  schedule: FlushSchedule,
  state: FlushState,
  now: DateTime.Utc,
): DateTime.Utc =>
  DateTime.subtractDuration(now, resendWait(schedule, state.unconfirmedSends));

/** When an hour sent at `sentAt`, and not confirmed, is to be sent again. */
export const resendAt = (
  schedule: FlushSchedule,
  state: FlushState,
  sentAt: DateTime.Utc,
): DateTime.Utc =>
  DateTime.addDuration(sentAt, resendWait(schedule, state.unconfirmedSends));

/**
 * Whether an hour needs sending, given the `resendCutoff` of now: it was
 * counted since it was last sent, or it is waiting for the ledger and was
 * last sent no later than the cutoff. A report holds the oldest hours that
 * need sending, up to the most it may, and nothing else. The repository
 * reads the same rule in SQL (`MeterRepository.due`).
 */
export const needsSending = (hour: MeterHour, cutoff: DateTime.Utc): boolean =>
  hour.isUnsent ||
  (hour.isWaiting &&
    (hour.sentAt === null ||
      DateTime.isLessThanOrEqualTo(hour.sentAt, cutoff)));
