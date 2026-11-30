/**
 * Which failures of a control-database statement go away on their own, and
 * how such a statement is tried again.
 *
 * The control database is one D1 database shared by every Worker. A
 * statement can fail for a reason that has nothing to do with the statement:
 * locally, `SQLITE_BUSY`, because the Workers are separate `workerd`
 * processes on one SQLite file; on Cloudflare, the transient errors D1
 * documents (the connection lost, the database reset or overloaded, a
 * storage timeout). Trying such a statement again a moment later usually
 * works, and one request should not fail because of it.
 *
 * Trying again is only safe when doing the statement twice cannot do harm,
 * so a failure is classified by what it says about the statement:
 *
 * - `NotApplied`: the database refused the statement before running it, so
 *   nothing was written and any statement may be sent again.
 * - `OutcomeUnknown`: the statement may or may not have run, because the
 *   failure came after it was sent. Only a read is sent again; a write could
 *   be applied twice.
 * - anything else is not transient, is never retried, and fails as it came.
 *
 * Matching is by message, the only thing D1 gives: its errors are plain
 * `Error`s. A message that matches nothing here is not transient.
 *
 * What is left once the retries are spent is `ControlDatabaseUnavailable`,
 * and `isUnavailable` finds it under whatever wrapped it, so an entry point
 * asks here too before it tells a caller to try again.
 */
import { Cause, Duration, Effect, Random, Schedule, Schema } from "effect";

/** What a transient failure says about the statement that met it. */
export type Transience = "NotApplied" | "OutcomeUnknown";

/**
 * The statement was refused, or rolled back, so nothing it would write was
 * kept.
 *
 * - `Failed to get session commit token`: what the local simulator (Alchemy's
 *   `D1DatabaseObject`, from Miniflare) answers when the database is busy.
 *   It runs a request's statements and then reads the session bookmark in
 *   one storage transaction; the bookmark needs the write lock, which
 *   another `workerd` process may hold (`SQLITE_BUSY` in workerd's own log),
 *   and when it fails the whole transaction is rolled back, writes included.
 *   JavaScript sees only `D1_ERROR: Failed to get session commit token:
 *   internal error; reference = ...`.
 * - `SQLITE_BUSY` / `database is locked`: SQLite could not take a lock.
 *   Every control-database statement is its own transaction (D1 holds none
 *   open), and one that cannot take its lock is rolled back whole.
 * - `D1 DB is overloaded`: D1 turned the request away from its queue
 *   (`Too many requests queued`, `Requests queued for too long`): it never
 *   reached the database.
 * - `Cannot resolve D1 DB due to transient issue`: no database was reached.
 *
 * A bare `internal error; reference = ...` is not here: it can mean
 * anything, including a statement that ran.
 */
const locked: ReadonlyArray<RegExp> = [
  /Failed to get session commit token/,
  /SQLITE_BUSY/,
  /database is locked/,
];

const notApplied: ReadonlyArray<RegExp> = [
  ...locked,
  /D1 DB is overloaded/,
  /Cannot resolve D1 DB due to transient issue/,
];

/**
 * The statement may have run: the database, or the way to it, went away
 * after it was sent.
 *
 * - `Network connection lost`: the answer was lost, not necessarily the
 *   statement.
 * - `... caused object to be reset` / `reset because its code was updated`
 *   / `exceeded timeout`: the database's Durable Object was restarted while
 *   the statement was in it.
 */
const outcomeUnknown: ReadonlyArray<RegExp> = [
  /Network connection lost/,
  /caused object to be reset/,
  /reset because its code was updated/,
  /storage operation exceeded timeout/,
];

const messagesOf = (error: unknown): ReadonlyArray<string> => {
  const messages: Array<string> = [];
  let current: unknown = error;
  // A driver may wrap the error D1 threw; look through a few causes.
  for (let depth = 0; depth < 5 && current !== undefined; depth++) {
    if (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    } else {
      if (typeof current === "string") messages.push(current);
      break;
    }
  }
  return messages;
};

const matches = (error: unknown, patterns: ReadonlyArray<RegExp>): boolean =>
  messagesOf(error).some((message) =>
    patterns.some((pattern) => pattern.test(message)),
  );

/** Whether a failure is transient, and if so what it says. */
export const classify = (error: unknown): Transience | undefined => {
  if (matches(error, notApplied)) return "NotApplied";
  if (matches(error, outcomeUnknown)) return "OutcomeUnknown";
  return undefined;
};

/**
 * Whether a failure is another process holding the database's lock: the
 * first three of `notApplied`, which only the local stack gives.
 */
export const isLocked = (error: unknown): boolean => matches(error, locked);

/**
 * Whether a statement only reads, so that running it twice changes nothing.
 * Only a statement that starts with `SELECT` counts: a `WITH` can lead to a
 * write in SQLite, and anything unrecognised is treated as a write.
 */
export const isRead = (sql: string): boolean =>
  /^\s*select\b/i.test(sql.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, ""));

/** Whether a statement that failed this way may be sent again. */
export const mayRepeat = (
  transience: Transience | undefined,
  read: boolean,
): boolean =>
  transience === "NotApplied" || (transience === "OutcomeUnknown" && read);

/**
 * How many times a statement is sent again, at most, after a failure that
 * is not a held lock.
 *
 * With the delays below, the last one is sent within 0.8 seconds of the
 * first (1.2 at the most, with jitter): well inside a Worker request, and
 * short enough that a caller still waiting is not kept long.
 */
export const retries = 5;

/**
 * How many times a statement is sent again while the database is locked
 * (`isLocked`): the last within 3.2 seconds of the first, 4.8 at the most.
 *
 * A lock is another local `workerd` process's, held for the whole of one
 * request to the simulator, and it always passes: but how soon depends on
 * when that process next runs. Most last milliseconds. On a machine with
 * every core busy (CI's end-to-end run, with several browsers starting) one
 * was seen to outlast six tries over 0.8 seconds, and an operator's sign-in
 * was refused for it. Waiting longer is right for a lock and for nothing
 * else: the failures Cloudflare gives keep the shorter bound above.
 */
export const lockRetries = 7;

/** How many times a statement that failed this way may be sent again. */
export const retriesFor = (error: unknown): number =>
  isLocked(error) ? lockRetries : retries;

/** The first delay, which doubles each time: 25, 50, 100, 200, 400 ms, and on. */
export const firstDelay = Duration.millis(25);

/**
 * Each delay is scaled by a random factor between one half and one and a
 * half, so Workers that met the same lock do not all come back together.
 */
const schedule = Schedule.exponential(firstDelay, 2).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.map(Random.next, (random) =>
      Duration.millis(Duration.toMillis(duration) * (0.5 + random)),
    ),
  ),
);

/** The longest a statement can spend waiting between this many tries. */
export const longestWaitOver = (times: number): Duration.Duration =>
  Duration.millis(Duration.toMillis(firstDelay) * (2 ** times - 1) * 1.5);

/** The longest any statement can spend waiting between its tries. */
export const longestWait = longestWaitOver(Math.max(retries, lockRetries));

/**
 * The control database could not run a statement, for a reason that should
 * pass: what is left of a transient failure once the retries are spent, or
 * a write whose outcome is unknown and so was not sent again. It is thrown
 * in place of the driver's own error, so that what reaches an entry point
 * says "try again" (503) and not "something broke" (500). Drizzle passes it
 * on as the cause of its query error; Better Auth is given it as an
 * `APIError` instead (`RetryingD1`'s `unavailable`).
 *
 * It is named for the control database, the first to use it; the Usage
 * database fails with it too, and its message says which one it was.
 */
export class ControlDatabaseUnavailable extends Schema.TaggedError<ControlDatabaseUnavailable>()(
  "ControlDatabaseUnavailable",
  {
    message: Schema.String,
    transience: Schema.Literals(["NotApplied", "OutcomeUnknown"]),
    /** How many times the statement was sent. */
    attempts: Schema.Number,
    cause: Schema.Defect(),
  },
) {}

/** How deep `isUnavailable` looks: enough for every driver's wrapping. */
const causeDepth = 8;

/** What a failure was caused by: its `cause`, or each failure in a `Cause`. */
const causesOf = (error: unknown): ReadonlyArray<unknown> => {
  if (Cause.isCause(error)) {
    return error.reasons.flatMap((reason) =>
      Cause.isFailReason(reason)
        ? [reason.error]
        : Cause.isDieReason(reason)
          ? [reason.defect]
          : [],
    );
  }
  return typeof error === "object" && error !== null && "cause" in error
    ? [error.cause]
    : [];
};

/**
 * Whether a failure is the control database being unavailable, however a
 * driver or a repository wrapped it: a `ControlDatabaseUnavailable`
 * anywhere among its causes. For an entry point deciding between "try
 * again" (503) and "something broke" (500).
 *
 * Through Drizzle the chain is `PersistenceError` (`failAs`), Drizzle's
 * query error, the `Cause` it keeps, `SqlError` and its reason, then this.
 * A failure without it, such as a broken constraint or a row that does not
 * decode, is not transient: sending the request again would fail the same
 * way.
 */
export const isUnavailable = (error: unknown): boolean => {
  const search = (current: unknown, depth: number): boolean =>
    current instanceof ControlDatabaseUnavailable ||
    (depth < causeDepth &&
      causesOf(current).some((cause) => search(cause, depth + 1)));
  return search(error, 0);
};

/** What a statement's log lines and errors call the database it is for. */
export const controlDatabase = "control database";

/**
 * Sends a statement, and again after a transient failure that allows it, up
 * to `retries` more times, or `lockRetries` while what it meets is a held
 * lock. A transient failure that is left at the end, or
 * that does not allow sending again, fails as `ControlDatabaseUnavailable`;
 * any other failure fails unchanged, after one try.
 *
 * `database` names the database in what is logged and in the error's
 * message (`controlDatabase` unless given): the Usage database is sent
 * through here too, and fails with the same error, since what an entry
 * point does with it is the same.
 */
export const retrying = <A, E, R>(
  statement: {
    readonly sql: string;
    readonly read: boolean;
    readonly database?: string | undefined;
  },
  send: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ControlDatabaseUnavailable, R> =>
  Effect.gen(function* () {
    const database = statement.database ?? controlDatabase;
    let attempts = 0;
    return yield* Effect.suspend(() => {
      attempts += 1;
      return send;
    }).pipe(
      Effect.tapError((error) => {
        const transience = classify(error);
        return transience !== undefined &&
          attempts <= retriesFor(error) &&
          mayRepeat(transience, statement.read)
          ? Effect.logWarning(
              `${database}: a statement failed transiently; sending it again`,
            ).pipe(
              Effect.annotateLogs({
                "durablehooks.d1.database": database,
                "durablehooks.d1.attempt": attempts,
                "durablehooks.d1.sql": statement.sql.slice(0, 120),
                "durablehooks.d1.error": messagesOf(error)[0] ?? String(error),
              }),
            )
          : Effect.void;
      }),
      Effect.retry({
        schedule,
        times: Math.max(retries, lockRetries),
        // By the failure just met: a lock is waited for longer.
        while: (error) =>
          attempts <= retriesFor(error) &&
          mayRepeat(classify(error), statement.read),
      }),
      Effect.mapError((error) => {
        const transience = classify(error);
        return transience === undefined
          ? error
          : new ControlDatabaseUnavailable({
              message: `The ${database} could not run a statement (${messagesOf(error)[0] ?? "transient failure"}). Try again.`,
              transience,
              attempts,
              cause: error,
            });
      }),
    );
  });
