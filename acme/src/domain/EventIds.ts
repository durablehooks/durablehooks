/**
 * How events are named: the minute they were sent in, their scenario and a
 * random suffix, as `20261130T1201Z-retry-3f9a0c41d2e7`.
 *
 * The minute comes first and is fixed-width, so names sort by when they
 * were sent, as the contract asks (`CanaryEventId`): a list pages by them,
 * and a prune compares them with a minute's prefix. The suffix is drawn at
 * random, so two runs in the same minute never name an event alike, and a
 * name, once used, is never made again: an event deleted from the ledger
 * cannot come back under its name and be sent a second time.
 */
import { CanaryEventId } from "@durablehooks/api/Canary";
import { DateTime, Effect } from "effect";
import { SecureRandom } from "effect/crypto";

const two = (value: number) => String(value).padStart(2, "0");

/** The minute a moment falls in, counted from the epoch. */
export const minuteOf = (moment: DateTime.Utc): number =>
  Math.floor(DateTime.toEpochMillis(moment) / 60_000);

/** A minute as the first part of a name: `20261130T1201Z`. */
export const prefixOf = (minute: number): string => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(minute * 60_000));
  return `${parts.year}${two(parts.month)}${two(parts.day)}T${two(parts.hour)}${two(parts.minute)}Z`;
};

/** The bytes of a suffix: 48 bits, so two runs never draw alike. */
const suffixBytes = 6;

/** A suffix, drawn at random: twelve lowercase hex digits. */
export const suffix = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(suffixBytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
});

/** The name of an event of a scenario sent in `minute`, with its suffix. */
export const make = (
  minute: number,
  scenario: string,
  suffix: string,
): CanaryEventId =>
  CanaryEventId.make(`${prefixOf(minute)}-${scenario}-${suffix}`);

/**
 * A name every event sent before `minute` sorts before, and none sent in
 * or after it: the minute's prefix alone.
 */
export const before = (minute: number): string => prefixOf(minute);
