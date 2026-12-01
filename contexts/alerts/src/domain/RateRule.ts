/**
 * How often a tenant is told, so a destination that flaps (failing,
 * delivering, failing again) is not a stream of alerts:
 *
 * - **At most one "opened" alert per destination per `window`.** An issue
 *   that opens within the window of its destination's last "opened" alert
 *   is held, not sent. When the window is over, every issue of that
 *   destination still held and still live is told in one alert
 *   (`Opened` with each of them, as they stand then); one resolved while
 *   it was held is dropped, never told. So a destination that keeps
 *   failing is never left untold, and one that recovered within the
 *   window is not told twice.
 * - **"Resolved" only for an issue whose opening was alerted.** A held
 *   issue resolved is told of nothing, as is one that opened while nobody
 *   was to be told.
 * - **Never on acknowledgement.** A person who acknowledged it knows.
 *
 * Pure: times in, a decision out. The use case keeps the times
 * (`AlertState`) and asks to be woken when a window ends.
 */
import { DateTime, Duration } from "effect";

/** How long after a destination's "opened" alert the next may be sent. */
export const window = Duration.minutes(15);

/**
 * Whether an issue of a destination opening at `now` is told at once:
 * yes unless its destination's last "opened" alert, `last`, was within the
 * window.
 */
export const tellsAt = (
  last: DateTime.Utc | null,
  now: DateTime.Utc,
): boolean => last === null || !DateTime.isLessThan(now, windowEnds(last));

/** When the window opened by an "opened" alert at `at` is over. */
export const windowEnds = (at: DateTime.Utc): DateTime.Utc =>
  DateTime.addDuration(at, window);

/**
 * The earliest time a window to be woken for ends, of the destinations
 * with issues held: `null` when none is.
 */
export const nextWake = (
  ends: ReadonlyArray<DateTime.Utc>,
): DateTime.Utc | null =>
  ends.reduce<DateTime.Utc | null>(
    (earliest, end) =>
      earliest === null || DateTime.isLessThan(end, earliest) ? end : earliest,
    null,
  );
