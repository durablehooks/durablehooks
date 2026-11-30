/**
 * How events are named: the minute they were due in, their scenario and
 * their place in that minute, as `20261130T1201Z-retry-00`.
 *
 * An event's name is decided by the schedule, not drawn at random, so a
 * second tick in the same minute (the cron and a manual `POST /tick`) finds
 * the events already sent by their names and sends none twice. The minute
 * comes first and is fixed-width, so names sort by when they were due, as
 * the contract asks (`CanaryEventId`): a list pages by them, and a prune
 * compares them with a minute's prefix.
 */
import { CanaryEventId } from "@durablehooks/api/Canary";
import { DateTime } from "effect";
import { startOf } from "./Schedule.ts";

const two = (value: number) => String(value).padStart(2, "0");

/** A minute as the first part of a name: `20261130T1201Z`. */
export const prefixOf = (minute: number): string => {
  const parts = DateTime.toPartsUtc(startOf(minute));
  return `${parts.year}${two(parts.month)}${two(parts.day)}T${two(parts.hour)}${two(parts.minute)}Z`;
};

/** The name of the `n`th event of a scenario in a minute. */
export const make = (
  minute: number,
  scenario: string,
  n: number,
): CanaryEventId =>
  CanaryEventId.make(`${prefixOf(minute)}-${scenario}-${two(n)}`);

/**
 * A name every event due before `minute` sorts before, and none due in or
 * after it: the minute's prefix alone.
 */
export const before = (minute: number): string => prefixOf(minute);
