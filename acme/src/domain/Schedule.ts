/**
 * What is due in a minute: how many events of each scenario, worked out
 * from the minute alone, so a tick needs no state to know what to send and
 * two ticks in one minute agree.
 *
 * A scenario sending `P` an hour sends `floor((m + 1)P / 60) - floor(mP / 60)`
 * in minute `m` (counted from the epoch): exactly `P` in every hour, as
 * evenly as whole events allow. Each scenario's minutes are shifted by its
 * place in the list, so those sending once an hour do not all send in the
 * same minute.
 */
import { DateTime } from "effect";
import type { Scenario } from "./Scenario.ts";

/** One event due: its scenario, its number in that scenario's sequence, and in the minute. */
export interface Due {
  readonly scenario: Scenario;
  /** Counted from the epoch: the event's place in its scenario's sequence. */
  readonly index: number;
  /** Its place among its scenario's events of this minute, from 0. */
  readonly n: number;
}

/** The minute a moment falls in, counted from the epoch. */
export const minuteOf = (moment: DateTime.Utc): number =>
  Math.floor(DateTime.toEpochMillis(moment) / 60_000);

/** The start of a minute. */
export const startOf = (minute: number): DateTime.Utc =>
  DateTime.makeUnsafe(minute * 60_000);

/**
 * Events an hour at a volume: scaled and rounded, and never none for a
 * scenario that sends at all unless the volume is none.
 */
export const perHourAt = (scenario: Scenario, volume: number): number =>
  volume <= 0 || scenario.perHour <= 0
    ? 0
    : Math.max(1, Math.round(scenario.perHour * volume));

/** Every event due in `minute`, in the scenarios' order. */
export const dueIn = (
  minute: number,
  scenarios: ReadonlyArray<Scenario>,
  volume: number,
): ReadonlyArray<Due> =>
  scenarios.flatMap((scenario, place) => {
    const perHour = perHourAt(scenario, volume);
    const shifted = minute + place * 7;
    const first = Math.floor((shifted * perHour) / 60);
    const count = Math.floor(((shifted + 1) * perHour) / 60) - first;
    return Array.from({ length: count }, (_, n) => ({
      scenario,
      index: first + n,
      n,
    }));
  });
