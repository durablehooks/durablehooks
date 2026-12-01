/**
 * The rules of the notifier's scheduled checks (docs/notices.md, "The
 * checks"): what counts as something to say, as pure functions of what was
 * read, and every threshold as a named number with why it is that number.
 *
 * The notifier reads (the directory, the usage ledger, the operator log)
 * and builds each `Found` from what these rules let through; the rules know
 * nothing of where the numbers came from, so each is tested on its own.
 * Whether the canary has stopped is not here: it is the canary report's
 * own rule (`mayHaveStopped` in `@durablehooks/api/Canary`), shared with
 * the control plane's Canary screen, which this context may not import.
 *
 * The thresholds are first guesses for a young service, set to say little
 * rather than much: a channel that cries wolf is muted. Change one here,
 * and in docs/notices.md.
 */
import { DateTime, Duration } from "effect";
import { ReportsNotRecorded } from "./Found.ts";

/**
 * Sign-ups from one domain in an hour, at least. A few colleagues joining
 * together is two or three; five in one hour is a company arriving, or
 * someone making accounts in bulk. Either is worth a look. Webmail domains
 * are not left out: five strangers at one in an hour is news too, until
 * the service is large enough that it is not, and then this number goes
 * up.
 */
export const signUpBurstAtLeast = 5;

/**
 * How many times its previous hour's webhooks a workspace must receive in
 * an hour to be a spike. A busy hour against a quiet one moves two or
 * three times; five is a launch, a backfill, or a sender stuck in a loop.
 */
export const volumeSpikeFactor = 5;

/**
 * The fewest webhooks in the hour for a spike: below this, a jump is small
 * numbers moving (1 to 5 is five times), no environment is near any limit,
 * and nobody needs telling.
 */
export const volumeSpikeFloor = 1_000;

/**
 * The share of a workspace's attempts in an hour that must fail for it to
 * be failing. A destination down fails every attempt; one that is flaky
 * fails some. Half is well past flaky, and a tenant whose deliveries
 * mostly fail may well think the service is to blame.
 */
export const failureShareAtLeast = 0.5;

/**
 * The fewest attempts in the hour for a failure spike, so a handful of
 * failures to a test endpoint is not news.
 */
export const failureAttemptsAtLeast = 100;

/**
 * The share of the most a Durable Object may hold (10 GB) at which an
 * environment's database is worth a word: enough room left to act before
 * writes start to fail, and the control plane marks the same share.
 */
export const storageShareAtLeast = 0.8;

/**
 * How long after it began an operator's action that still says `started`
 * is stuck. An action is one or two calls, done in seconds; ten minutes
 * is far past any that is still running.
 */
export const stuckAfter = Duration.minutes(10);

/**
 * How far back stuck actions are looked for. Nothing ends a `started` row
 * later, so one stuck stays stuck: it is said once, while it is in this
 * window, and then left to the Log, where it shows as started.
 */
export const stuckLookback = Duration.hours(24);

/** How many dead letters are read for an hour: more says "at least". */
export const deadLettersRead = 100;

/** How many of the ledger's largest environments the storage check reads. */
export const largestRead = 20;

/** How many of the busiest workspaces the spike checks read. */
export const busiestRead = 25;

/** A span of time, from one moment up to (not including) another. */
export interface Window {
  readonly from: DateTime.Utc;
  readonly until: DateTime.Utc;
}

const hourMillis = Duration.toMillis(Duration.hours(1));

/** The start of the hour `now` is in. */
export const startOfHour = (now: DateTime.Utc): DateTime.Utc =>
  DateTime.makeUnsafe(
    Math.floor(DateTime.toEpochMillis(now) / hourMillis) * hourMillis,
  );

/**
 * The whole hour before the one `now` is in: what the hourly checks count.
 * They run a few minutes after the hour, so the ledger, at most five
 * minutes behind the objects, has the whole of it.
 */
export const lastHour = (now: DateTime.Utc): Window => {
  const until = startOfHour(now);
  return { from: DateTime.subtract(until, { hours: 1 }), until };
};

/**
 * The 24 whole hours before the hour `now` is in: what the daily digest
 * covers. It runs at 08:10 UTC, so it covers 08:00 to 08:00.
 */
export const lastDay = (now: DateTime.Utc): Window => {
  const until = startOfHour(now);
  return { from: DateTime.subtract(until, { hours: 24 }), until };
};

/** Meter totals by name, as the ledger answers them. */
export type Meters = Readonly<Record<string, number>>;

/** A meter's total, nothing where the ledger has none. */
export const meter = (meters: Meters, name: string): number =>
  meters[name] ?? 0;

/** Every attempt: the dispatcher's and machines' running `dh listen`. */
export const allAttempts = (meters: Meters): number =>
  meter(meters, "attempts") + meter(meters, "relay_attempts");

/**
 * The attempts that did not deliver their delivery: every attempt, less
 * the deliveries delivered, since each is delivered by exactly one attempt
 * and both are counted in the hour that attempt was recorded.
 */
export const failedAttempts = (meters: Meters): number =>
  Math.max(0, allAttempts(meters) - meter(meters, "delivered"));

/** Whether this many sign-ups from one domain in an hour is a burst. */
export const isSignUpBurst = (count: number): boolean =>
  count >= signUpBurstAtLeast;

/** Whether a workspace's webhooks this hour against the last are a spike. */
export const isVolumeSpike = (counts: {
  readonly requests: number;
  readonly previousRequests: number;
}): boolean =>
  counts.requests >= volumeSpikeFloor &&
  counts.requests >= volumeSpikeFactor * counts.previousRequests;

/** Whether a workspace's attempts in an hour mostly failed. */
export const isFailureSpike = (meters: Meters): boolean => {
  const attempts = allAttempts(meters);
  return (
    attempts >= failureAttemptsAtLeast &&
    failedAttempts(meters) >= failureShareAtLeast * attempts
  );
};

/** Whether a database this large is near the limit. */
export const isNearStorageLimit = (
  bytes: number,
  limitBytes: number,
): boolean => bytes >= storageShareAtLeast * limitBytes;

/**
 * Whether an operator's action is stuck at `now`: it still says `started`
 * more than `stuckAfter` after it began, and began within `stuckLookback`.
 */
export const isStuck = (
  now: DateTime.Utc,
  action: { readonly outcome: string; readonly at: DateTime.Utc },
): boolean => {
  if (action.outcome !== "started") {
    return false;
  }
  const age = DateTime.toEpochMillis(now) - DateTime.toEpochMillis(action.at);
  return (
    age > Duration.toMillis(stuckAfter) &&
    age <= Duration.toMillis(stuckLookback)
  );
};

/** A dead letter as the check reads it: when, from where, and why. */
export interface Letter {
  readonly at: DateTime.Utc;
  readonly environmentId: string | null;
  readonly reason: string;
}

/**
 * The usage reports not recorded in an hour, from the newest dead letters
 * the ledger keeps (`read` of them, newest first), or null when there were
 * none. If as many were read as asked and the oldest of them is still in
 * the hour (or after it), there may be more of the hour's than were read,
 * newer letters having filled the read: the finding says so.
 */
export const reportsNotRecorded = (
  hour: Window,
  letters: ReadonlyArray<Letter>,
  read: number,
): ReportsNotRecorded | null => {
  const from = DateTime.toEpochMillis(hour.from);
  const until = DateTime.toEpochMillis(hour.until);
  const inHour = letters.filter((letter) => {
    const at = DateTime.toEpochMillis(letter.at);
    return at >= from && at < until;
  });
  if (inHour.length === 0) {
    return null;
  }
  const byReason = new Map<string, number>();
  for (const letter of inHour) {
    byReason.set(letter.reason, (byReason.get(letter.reason) ?? 0) + 1);
  }
  const environments = new Set(
    inHour.flatMap((letter) =>
      letter.environmentId === null ? [] : [letter.environmentId],
    ),
  );
  return new ReportsNotRecorded({
    count: inHour.length,
    more:
      letters.length >= read &&
      Math.min(...letters.map((letter) => DateTime.toEpochMillis(letter.at))) >=
        from,
    reasons: [...byReason]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1)),
    environments: environments.size,
    from: hour.from,
    until: hour.until,
  });
};
