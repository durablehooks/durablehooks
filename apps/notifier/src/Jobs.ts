/**
 * The notifier's three scheduled jobs (docs/notices.md, "The checks" and
 * "The daily digest"), each an Effect of its own so it is run by its cron
 * trigger in the Worker and by hand in the tests:
 *
 * - `everyFiveMinutes`: can the operators' list be read, and is the canary
 *   up. Each stops something working, or someone noticing, until it is
 *   put right, so it is looked at often. Also retry pending deploy edits.
 * - `hourly`: the checks over the hour that has just ended (a burst of
 *   sign-ups, a spike of webhooks or of failures, reports not recorded),
 *   and the ones of state that change slowly (storage near the limit,
 *   operators' actions left unfinished); the roll-up of the errors
 *   the other Workers kept having (`ErrorAlerts.rollUp`); and the
 *   threads kept in Slack forgotten once they are 30 days old
 *   (`Threads.forgetOpenedBefore`).
 * - `daily`: the digest of the 24 hours to the hour it runs in.
 *
 * A check whose read fails is logged and left out of its run, and the
 * others go on: one database that cannot answer never hides what another
 * shows. What the checks that ran found goes to `Alerting`, which posts
 * what the cool-downs allow; if it cannot, that is logged, and the hourly
 * job's roll-up and forgetting still run. The digest goes on the notices
 * queue (`Notices`), like any producer's notice, so that Slack being down
 * at that moment costs it a retry, not the day's digest: it has no next
 * run an hour later to be said by, as a finding has.
 *
 * A job never fails: whatever went wrong is logged, as an error, and the
 * cron trigger's run ends. The time is the `Clock`'s, so a test moves it.
 */
import { Alerting } from "@durablehooks/notices/application/Alerting";
import { Announcer } from "@durablehooks/notices/application/Announcer";
import { ErrorAlerts } from "@durablehooks/notices/application/ErrorAlerts";
import { Notices } from "@durablehooks/notices/application/Notices";
import { Threads } from "@durablehooks/notices/application/Threads";
import * as Rules from "@durablehooks/notices/domain/Checks";
import type { Check, Found } from "@durablehooks/notices/domain/Found";
import { Digest } from "@durablehooks/notices/domain/Notice";
import { threadLife } from "@durablehooks/notices/domain/Threading";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import * as UsageScope from "@durablehooks/usage/domain/UsageScope";
import { Clock, DateTime, Effect, Option } from "effect";
import * as Checks from "./Checks.ts";

/** The cron expressions the Worker gives each job, in UTC. */
export const schedules = {
  everyFiveMinutes: "*/5 * * * *",
  /**
   * Ten minutes past each hour: the ledger is at most five minutes behind
   * the environments, so by then it has the whole of the hour just ended.
   */
  hourly: "10 * * * *",
  /** 08:10 UTC, for the same reason: the digest covers 08:00 to 08:00. */
  daily: "10 8 * * *",
} as const;

/** The time now, from the `Clock`. */
const now = Effect.map(Clock.currentTimeMillis, (millis) =>
  DateTime.makeUnsafe(millis),
);

/** What one check answered: what it found, or that it did not run. */
type Outcome = {
  readonly check: Check;
  readonly found: Option.Option<ReadonlyArray<Found>>;
};

/**
 * Runs one check. A failure is logged and answered as not run, so the
 * other checks of the job go on and nothing this one said is called over.
 */
const attempt = <E, R>(
  check: Check,
  run: Effect.Effect<Option.Option<ReadonlyArray<Found>>, E, R>,
): Effect.Effect<Outcome, never, R> =>
  run.pipe(
    Effect.map((found) => ({ check, found })),
    Effect.catchCause((cause) =>
      Effect.logError(
        `the ${check} check could not run; it is left out of this run`,
        cause,
      ).pipe(Effect.as({ check, found: Option.none() })),
    ),
  );

/** Gives what the checks that ran found to `Alerting`, and logs what it said. */
const raiseFound = Effect.fn("Jobs.raise")(function* (
  job: string,
  outcomes: ReadonlyArray<Outcome>,
) {
  const alerting = yield* Alerting;
  const ran = outcomes.flatMap((outcome) =>
    Option.isSome(outcome.found) ? [outcome.check] : [],
  );
  const found = outcomes.flatMap((outcome) =>
    Option.getOrElse(outcome.found, () => []),
  );
  const raised = yield* alerting.raise({ ran, found });
  yield* Effect.logInfo(`the ${job} checks ran`).pipe(
    Effect.annotateLogs({
      "durablehooks.notice.checks": ran.join(","),
      "durablehooks.notice.found": found.length,
      "durablehooks.notice.said": raised.said.join(","),
      "durablehooks.notice.recovered": raised.recovered.join(","),
    }),
  );
});

/**
 * `raiseFound`, whose own failure (a cool-down table that cannot answer)
 * is logged and ends nothing else: the hourly job's roll-up and its
 * forgetting of old threads read stores of their own, and still run.
 */
const raise = (job: string, outcomes: ReadonlyArray<Outcome>) =>
  raiseFound(job, outcomes).pipe(
    Effect.catchCause((cause) =>
      Effect.logError(`what the ${job} checks found could not be said`, cause),
    ),
  );

/** Ends a job: anything that went wrong is logged, and nothing fails. */
const ended =
  (job: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logError(`the ${job} job failed`, cause),
      ),
      Effect.withSpan(`Notifier.${job}`),
    );

/** The operators' list and the canary. */
export const everyFiveMinutes = Effect.gen(function* () {
  const at = yield* now;
  const outcomes = [
    yield* attempt("operators", Checks.operatorList()),
    yield* attempt("canary", Checks.canary(at)),
  ];
  yield* raise("five-minute", outcomes);
  yield* (yield* Announcer).retryRetirements;
}).pipe(ended("five-minute"));

/** The hour's checks, over the whole hour just ended. */
export const hourly = Effect.gen(function* () {
  const at = yield* now;
  const hour = Rules.lastHour(at);
  // One after another: D1 answers one query at a time, so nothing is
  // gained by asking at once.
  const outcomes = [
    yield* attempt("sign-up-burst", Checks.signUpBursts(hour)),
    yield* attempt("volume-spike", Checks.volumeSpikes(hour)),
    yield* attempt("failure-spike", Checks.failureSpikes(hour)),
    yield* attempt("storage", Checks.storageNearLimit()),
    yield* attempt("reports-not-recorded", Checks.reportsNotRecorded(hour)),
    yield* attempt("stuck-action", Checks.stuckActions(at)),
  ];
  yield* raise("hourly", outcomes);
  yield* rollUpErrors;
  yield* forgetOldThreads(at);
}).pipe(ended("hourly"));

/**
 * The threads kept in Slack that were opened more than `threadLife` ago,
 * forgotten: a notice for one after that is a message of its own. Its own
 * failure is logged and ends nothing else.
 */
const forgetOldThreads = (at: DateTime.Utc) =>
  Effect.gen(function* () {
    const threads = yield* Threads;
    yield* threads.forgetOpenedBefore(
      DateTime.subtractDuration(at, threadLife),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("the old threads could not be forgotten", cause),
    ),
  );

/**
 * The errors that kept happening, in one message, and those that stopped
 * forgotten. Its own failure is logged and ends nothing else.
 */
const rollUpErrors = Effect.gen(function* () {
  const alerts = yield* ErrorAlerts;
  const rolled = yield* alerts.rollUp;
  yield* Effect.logInfo("the errors were rolled up").pipe(
    Effect.annotateLogs({
      "durablehooks.notice.said": rolled.said.length,
      "durablehooks.notice.forgotten": rolled.forgotten.length,
    }),
  );
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("the errors could not be rolled up", cause),
  ),
);

/** How many of the day's busiest workspaces the digest names. */
export const busiestShown = 5;

/**
 * The digest of the 24 hours to the start of the hour `at` is in, against
 * the 24 before: from the directory and the ledger.
 */
export const digestAt = Effect.fn("Jobs.digestAt")(function* (
  at: DateTime.Utc,
) {
  const usage = yield* UsageReads;
  const people = yield* PeopleRepository;
  const directory = yield* WorkspaceDirectoryRepository;
  const environments = yield* EnvironmentRepository;

  const day = Rules.lastDay(at);
  const range = Checks.rangeOf(day);
  const previous = range.previous;

  const totals = yield* usage.totals(UsageScope.all, range);
  const before = yield* usage.totals(UsageScope.all, previous);
  const active = yield* usage.active(UsageScope.all, range);
  const activeBefore = yield* usage.active(UsageScope.all, previous);
  const busiest = yield* usage.workspaces(range, {
    _tag: "Ranked",
    meter: "requests",
    limit: busiestShown,
  });
  const nameOf = yield* Checks.workspaceNames(
    busiest.map((row) => row.workspaceId),
  );

  // The directory counts what was made since a moment, up to now: the
  // day's is what was made since its start less what was made since its
  // end, and the same for the day before.
  const peopleSince = (since: DateTime.Utc) =>
    people.count({ createdSince: since });
  const workspacesSince = (since: DateTime.Utc) =>
    directory.count({ createdSince: since });
  const [peopleThen, peopleFrom, peopleUntil] = [
    yield* peopleSince(previous.from),
    yield* peopleSince(range.from),
    yield* peopleSince(range.until),
  ];
  const [workspacesThen, workspacesFrom, workspacesUntil] = [
    yield* workspacesSince(previous.from),
    yield* workspacesSince(range.from),
    yield* workspacesSince(range.until),
  ];
  const environmentCount = yield* environments.count();

  const figure = (name: string) => ({
    now: Rules.meter(totals, name),
    before: Rules.meter(before, name),
  });
  return new Digest({
    from: day.from,
    until: day.until,
    signUps: {
      now: peopleFrom.created - peopleUntil.created,
      before: peopleThen.created - peopleFrom.created,
    },
    workspacesCreated: {
      now: workspacesFrom.created - workspacesUntil.created,
      before: workspacesThen.created - workspacesFrom.created,
    },
    activeWorkspaces: {
      now: active.workspaces,
      before: activeBefore.workspaces,
    },
    requests: figure("requests"),
    delivered: figure("delivered"),
    failed: figure("failed"),
    attempts: {
      now: Rules.allAttempts(totals),
      before: Rules.allAttempts(before),
    },
    busiest: busiest.map((row) => ({
      workspaceId: row.workspaceId,
      name: nameOf(row.workspaceId),
      requests: Rules.meter(row.meters, "requests"),
    })),
    people: peopleUntil.total,
    workspaces: workspacesUntil.total,
    environments: environmentCount.total,
    at,
  });
});

/** The daily digest, put on the notices queue. */
export const daily = Effect.gen(function* () {
  const notices = yield* Notices;
  yield* notices.send(yield* digestAt(yield* now));
}).pipe(ended("daily"));
