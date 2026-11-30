/**
 * A whole day in UTC, named by its start: the grain the ledger rolls hours
 * up into, and the grain of a range of days. Kept as milliseconds in a row,
 * as an hour is (`Hour.ts`).
 *
 * A day is always UTC: a day in a time zone a half hour off would need
 * hours cut in two (docs/usage.md, "What hours cost").
 */
import { DateTime, Duration } from "effect";

/** The length of one day. */
export const length = Duration.days(1);

const dayMillis = Duration.toMillis(length);

/** The start of the UTC day a moment falls in, in milliseconds. */
export const millisOf = (time: DateTime.Utc): number =>
  Math.floor(DateTime.toEpochMillis(time) / dayMillis) * dayMillis;

/** The start of the UTC day a moment falls in. */
export const startOf = (time: DateTime.Utc): DateTime.Utc =>
  DateTime.makeUnsafe(millisOf(time));
