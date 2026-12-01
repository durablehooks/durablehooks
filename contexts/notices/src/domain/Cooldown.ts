/**
 * When a finding is said, and when it is said to be over (docs/notices.md,
 * "Not saying it twice"): pure rules over what the checks found and what
 * has been said before, which the control database keeps by each
 * finding's key (`notice_cooldowns`, through `CooldownRepository`).
 *
 * - **New.** A finding with no entry is said at once.
 * - **Still true.** A finding said before is said again only once its
 *   check's cool-down has passed since it was last said, and then says
 *   since when it has been true.
 * - **Over.** A check whose findings are states (`recovers`: the
 *   operators' list, the canary) says when one has cleared: its key was
 *   not found by a run of its check that worked. Its entry then goes, so
 *   the next time it is new. Any other check's entry that is no longer
 *   found is forgotten quietly, but only once its cool-down has passed: a
 *   spike that comes and goes and comes back within six hours is said
 *   once.
 * - **Not run.** A check that could not run (its read failed) found
 *   nothing either way: its entries stay as they are, and nothing is said
 *   to be over because it could not be looked at.
 *
 * The cool-downs are per check: as long as what was said stays useful,
 * and short where it is something to act on now.
 */
import { DateTime, Duration, Schema } from "effect";
import { Check, checkOf, type Found, keyOf } from "./Found.ts";

/** What was said of a finding, as the control database keeps it. */
export class CooldownEntry extends Schema.Class<CooldownEntry>(
  "@durablehooks/notices/CooldownEntry",
)({
  key: Schema.NonEmptyString,
  check: Check,
  /** When it was first said: since when it has been true, as far as known. */
  firstAt: Schema.DateTimeUtc,
  /** When it was last said. */
  lastAt: Schema.DateTimeUtc,
}) {}

/**
 * How long a finding still true waits before it is said again:
 *
 * - A burst of sign-ups, a spike of webhooks or of failures, reports not
 *   recorded: six hours. Long enough not to repeat through an incident,
 *   short enough that one lasting all day is said through it.
 * - Storage: a day. A database fills over days, and once a day is plenty
 *   of reminders.
 * - A stuck action: a day, as long as `stuckLookback` in `Checks.ts`, so
 *   each is said once: nothing ends a stuck action, and once it has been
 *   said, the Log has it.
 * - The operators' list and the canary: an hour. Each is a state that
 *   stops something working until someone acts, and says when it ends.
 */
export const cooldownOf = (check: Check): Duration.Duration => {
  switch (check) {
    case "sign-up-burst":
    case "volume-spike":
    case "failure-spike":
    case "reports-not-recorded":
      return Duration.hours(6);
    case "storage":
    case "stuck-action":
      return Duration.hours(24);
    case "operators":
    case "canary":
      return Duration.hours(1);
  }
};

/**
 * Whether a check's findings are states that say when they are over. The
 * others are things that happened (a burst, a spike), or, for a stuck
 * action, a state nothing ever ends: there is no "recovered" to say.
 */
export const recovers = (check: Check): boolean =>
  check === "operators" || check === "canary";

/** A finding to say, and since when it has been true if it was said before. */
export interface ToSay {
  readonly found: Found;
  readonly key: string;
  readonly since: DateTime.Utc | null;
}

export interface Plan {
  /** Findings to say now, in the order they were found. */
  readonly say: ReadonlyArray<ToSay>;
  /** Entries whose state is over: say so, and forget them. */
  readonly recovered: ReadonlyArray<CooldownEntry>;
  /** Entries to forget without a word. */
  readonly forget: ReadonlyArray<string>;
}

/** Whether a cool-down has passed at `now` since `lastAt`. */
const cooled = (now: DateTime.Utc, entry: CooldownEntry): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(entry.lastAt) >=
  Duration.toMillis(cooldownOf(entry.check));

/**
 * What to say and forget at `now`, from what the checks that ran (`ran`)
 * found, and what was said before (`entries`). A finding found twice in
 * one run is said once.
 */
export const plan = (input: {
  readonly now: DateTime.Utc;
  readonly ran: ReadonlyArray<Check>;
  readonly found: ReadonlyArray<Found>;
  readonly entries: ReadonlyArray<CooldownEntry>;
}): Plan => {
  const { now } = input;
  const ran = new Set(input.ran);
  const entries = new Map(input.entries.map((entry) => [entry.key, entry]));

  const found = new Map<string, Found>();
  for (const each of input.found) {
    // Only what a check that ran found counts.
    if (ran.has(checkOf(each)) && !found.has(keyOf(each))) {
      found.set(keyOf(each), each);
    }
  }

  const say: Array<ToSay> = [];
  for (const [key, each] of found) {
    const entry = entries.get(key);
    if (entry === undefined) {
      say.push({ found: each, key, since: null });
    } else if (cooled(now, entry)) {
      say.push({ found: each, key, since: entry.firstAt });
    }
  }

  const recovered: Array<CooldownEntry> = [];
  const forget: Array<string> = [];
  for (const entry of input.entries) {
    if (!ran.has(entry.check) || found.has(entry.key)) {
      continue;
    }
    if (recovers(entry.check)) {
      recovered.push(entry);
    } else if (cooled(now, entry)) {
      forget.push(entry.key);
    }
  }

  return { say, recovered, forget };
};
