/**
 * The rules of retention: how long an environment keeps its history, and
 * when what has aged out is pruned (docs/definition.md, "Retention").
 *
 * A request received a retention ago or longer, none of whose
 * deliveries is pending, goes whole: its row, its deliveries, their
 * attempts, and the change log's rows about any of them. A held request
 * (one verification held, with no delivery) is kept the shorter of the
 * retention and `heldAtMost`. A request with a pending delivery waits,
 * however old, until that delivery settles: "no pending delivery" is the
 * rule, not a list of settled statuses, so a status added later is covered.
 *
 * How long is not decided here: `RetentionPolicy` answers it for the
 * environment, or answers nothing, and then nothing is ever pruned. Pure,
 * so the timing is tested apart from storage and the alarm.
 */
import { DateTime, Duration, Schema } from "effect";

/** The longest a held request is kept, whatever the retention. */
export const heldAtMost = Duration.days(7);

/** How long a held request is kept under a retention of `keep`. */
export const keepHeld = (keep: Duration.Duration): Duration.Duration =>
  Duration.min(keep, heldAtMost);

/**
 * The moments by which a request has aged out, at `now`: any request
 * received at or before `all`, and a held one at or before `held`, which is
 * never earlier than `all`.
 */
export interface Cutoffs {
  readonly all: DateTime.Utc;
  readonly held: DateTime.Utc;
}

export const cutoffs = (
  keep: Duration.Duration,
  now: DateTime.Utc,
): Cutoffs => ({
  all: DateTime.subtractDuration(now, keep),
  held: DateTime.subtractDuration(now, keepHeld(keep)),
});

/** When a request received at `receivedAt` ages out. */
export const dueAt = (
  receivedAt: DateTime.Utc,
  keep: Duration.Duration,
  held: boolean,
): DateTime.Utc =>
  DateTime.addDuration(receivedAt, held ? keepHeld(keep) : keep);

/**
 * The most requests one run prunes, with all of their rows. Each request
 * is some forty rows written to delete (its row, a delivery, an attempt or
 * two, its log rows, and every index entry of each), so a run writes a few
 * thousand rows at most, in one transaction of a few milliseconds that
 * holds up no webhook for long. A hundred identifiers is also exactly what
 * one statement may bind.
 */
export const batchSize = 100;

/**
 * How soon to run again after a run that pruned a whole batch: more may be
 * due. Paced, not at once: a backlog (retention turned on, or shortened,
 * over a long history) is cleared at up to 36,000 requests an hour, well
 * above what an environment takes in, while every row deleted is a row
 * written, which costs and counts against a daily limit, and spreading a
 * backlog leaves room under that limit for the webhooks still arriving.
 */
export const again = Duration.seconds(10);

/**
 * The least time between two runs that each pruned less than a batch. A
 * busy environment has something aging out every moment: woken for each,
 * it would run for every webhook. So what ages out within the hour after a
 * run waits for one run then, and history is kept up to an hour past its
 * retention. An idle environment is woken only when its oldest request
 * ages out.
 */
export const atMostEvery = Duration.hours(1);

/** What a run, or an instance starting, found of what is left. */
export interface Left {
  /** The run pruned a whole batch: more may be due now. */
  readonly full: boolean;
  /**
   * Some request has aged out but waits on a pending delivery: it is
   * pruned once that settles, by a run no later than `atMostEvery` on.
   */
  readonly waiting: boolean;
  /** The oldest request not yet aged out, received when; none if none. */
  readonly oldest: DateTime.Utc | null;
  /** The oldest held request not yet aged out as a held one; none if none. */
  readonly oldestHeld: DateTime.Utc | null;
}

/**
 * When to be woken next, after a run at `now` under a retention of
 * `keep`, or `null` when nothing is left that will ever age out. A whole
 * batch: again soon. Otherwise when the next request ages out, and no
 * sooner than `atMostEvery` from now; a request waiting on a delivery is
 * looked at again then.
 */
export const nextRun = (
  now: DateTime.Utc,
  keep: Duration.Duration,
  left: Left,
): DateTime.Utc | null => {
  if (left.full) {
    return DateTime.addDuration(now, again);
  }
  const candidates = [
    ...(left.waiting ? [now] : []),
    ...(left.oldest === null ? [] : [dueAt(left.oldest, keep, false)]),
    ...(left.oldestHeld === null ? [] : [dueAt(left.oldestHeld, keep, true)]),
  ];
  if (candidates.length === 0) {
    return null;
  }
  const earliest = candidates.reduce((a, b) => DateTime.min(a, b));
  return DateTime.max(earliest, DateTime.addDuration(now, atMostEvery));
};

/**
 * The deployment setting `DURABLEHOOKS_RETENTION_DAYS`: a whole number of
 * days, at least 1, written as digits alone. Anything else is refused,
 * rather than read as something it might have meant.
 */
export const DaysFromString = Schema.String.check(
  Schema.isPattern(/^[0-9]+$/, {
    message: "Expected a whole number of days, such as 30",
  }),
).pipe(
  Schema.decodeTo(Schema.NumberFromString),
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);

/** A retention of so many days. */
export const ofDays = (days: number): Duration.Duration => Duration.days(days);

/**
 * Past this many bytes an environment's database is pruned for size,
 * whatever its retention: 8 GB of the 10 GB a Durable Object may hold
 * (docs/billing.md, "The storage ceiling"). Without it a busy environment
 * on a long history, or on none, fails at ingest when the limit is reached.
 */
export const ceilingBytes = 8 * 1024 ** 3;

/** Whether a database of `bytes` (`null`: not known) is past `ceiling`. */
export const overCeiling = (bytes: number | null, ceiling: number): boolean =>
  bytes !== null && bytes > ceiling;

/**
 * Whether a run that pruned for size should run again soon: it pruned a
 * whole batch, the database is smaller for it, and still past the
 * ceiling. One that did not make it smaller is not run again on its own,
 * which would delete everything settled: SQLite reuses the pages a delete
 * frees before it grows, so a database that does not shrink at least stops
 * growing, and the next webhook past the ceiling asks again
 * (`Pruning.checkSize`).
 */
export const shrinking = (options: {
  readonly before: number | null;
  readonly after: number | null;
  readonly ceiling: number;
  readonly full: boolean;
}): boolean =>
  options.full &&
  options.before !== null &&
  options.after !== null &&
  options.after < options.before &&
  overCeiling(options.after, options.ceiling);
