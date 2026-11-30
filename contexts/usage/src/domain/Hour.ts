/**
 * The grain of usage: a whole hour in UTC, named by its start. Every count
 * belongs to the hour it happened in, by the object's clock.
 *
 * An hour is the grain because nothing that reads the ledger needs finer
 * (docs/usage.md, "Why totals by the hour"). It is kept as milliseconds in
 * a row, as the chart's five-minute slots are (`Stats.slotOf`).
 */
import { DateTime, Duration } from "effect";

/** The length of one hour. */
export const length = Duration.hours(1);

const hourMillis = Duration.toMillis(length);

/** The start of the hour a moment falls in, in milliseconds. */
export const millisOf = (time: DateTime.Utc): number =>
  Math.floor(DateTime.toEpochMillis(time) / hourMillis) * hourMillis;

/** The start of the hour a moment falls in. */
export const startOf = (time: DateTime.Utc): DateTime.Utc =>
  DateTime.makeUnsafe(millisOf(time));
