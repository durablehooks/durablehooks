/**
 * Which control-database failures are tried again, and how: classified by
 * the messages D1 and its local simulator give, and retried on the test's
 * clock.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Cause, Clock, Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import * as TransientFailure from "../src/TransientFailure.ts";

/** What the local simulator throws when another Worker holds the lock. */
const busy = new Error(
  "D1_ERROR: Failed to get session commit token: internal error; reference = 2uqn93abd6d5hrhgbbk3idfc",
  {
    cause: new Error(
      "Failed to get session commit token: internal error; reference = 2uqn93abd6d5hrhgbbk3idfc",
    ),
  },
);
const overloaded = new Error(
  "D1_ERROR: D1 DB is overloaded. Too many requests queued.",
);
const connectionLost = new Error("D1_ERROR: Network connection lost.");
const constraint = new Error(
  "D1_ERROR: UNIQUE constraint failed: environments.slug: SQLITE_CONSTRAINT",
);

const read = { sql: 'select "id" from "environments" limit ?', read: true };
const write = {
  sql: 'insert into "environments" ("id") values (?)',
  read: false,
};

/**
 * A statement that fails with these errors in turn and then succeeds, and
 * records when, on the test's clock, it was sent.
 */
const statement = (failures: ReadonlyArray<unknown>) => {
  const sent: Array<number> = [];
  const send = Effect.gen(function* () {
    sent.push(yield* Clock.currentTimeMillis);
    const failure = failures[sent.length - 1];
    return failure === undefined ? "rows" : yield* Effect.fail(failure);
  });
  return { sent, send };
};

/** What a statement failed with, if it failed. */
const failureOf = <A, E>(exit: Exit.Exit<A, E>): unknown =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

/** Runs a retried statement to its end, moving the clock past every delay. */
const settle = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* TestClock.adjust(
      Duration.sum(TransientFailure.longestWait, Duration.seconds(1)),
    );
    return yield* Fiber.await(fiber);
  });

describe("TransientFailure.classify", () => {
  it.effect("the database being busy: refused, nothing applied", () =>
    Effect.sync(() => {
      for (const message of [
        busy.message,
        "D1_ERROR: database is locked: SQLITE_BUSY",
        "SQLITE_BUSY_SNAPSHOT",
        "D1_ERROR: D1 DB is overloaded. Too many requests queued.",
        "D1_ERROR: D1 DB is overloaded. Requests queued for too long.",
        "D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node.",
      ]) {
        expect(TransientFailure.classify(new Error(message))).toBe(
          "NotApplied",
        );
      }
    }),
  );

  it.effect("the database going away mid-statement: outcome unknown", () =>
    Effect.sync(() => {
      for (const message of [
        connectionLost.message,
        "D1_ERROR: Internal error in D1 DB storage caused object to be reset.",
        "D1_ERROR: D1 DB reset because its code was updated.",
        "D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset.",
      ]) {
        expect(TransientFailure.classify(new Error(message))).toBe(
          "OutcomeUnknown",
        );
      }
    }),
  );

  it.effect("anything else is not transient", () =>
    Effect.sync(() => {
      for (const error of [
        constraint,
        new Error("D1_ERROR: no such table: environments"),
        new Error("D1_ERROR: internal error; reference = abc"),
        new Error(
          "D1_ERROR: D1 DB's isolate exceeded its memory limit and was reset.",
        ),
        undefined,
        { message: "SQLITE_BUSY" },
      ]) {
        expect(TransientFailure.classify(error)).toBeUndefined();
      }
    }),
  );

  it.effect("looks through the causes a driver wraps it in", () =>
    Effect.sync(() => {
      const wrapped = new Error("Failed to execute statement", {
        cause: new Error("query failed", { cause: busy }),
      });

      expect(TransientFailure.classify(wrapped)).toBe("NotApplied");
    }),
  );
});

describe("TransientFailure.isRead", () => {
  it.effect("only a SELECT is a read", () =>
    Effect.sync(() => {
      expect(TransientFailure.isRead('select "id" from "member"')).toBe(true);
      expect(
        TransientFailure.isRead("  SELECT * FROM pragma_table_info(?)"),
      ).toBe(true);
      expect(TransientFailure.isRead("/* x */ select 1")).toBe(true);
      for (const sql of [
        'insert into "session" values (?) returning *',
        'update "api_keys" set "last_used_at" = ?',
        'delete from "deviceCode" where "id" = ?',
        "with gone as (select 1) delete from session",
        "",
      ]) {
        expect(TransientFailure.isRead(sql)).toBe(false);
      }
    }),
  );
});

describe("TransientFailure.retrying", () => {
  it.effect("sends a busy statement again, and succeeds", () =>
    Effect.gen(function* () {
      const { sent, send } = statement([busy, busy]);

      const exit = yield* settle(TransientFailure.retrying(write, send));

      expect(exit).toEqual(Exit.succeed("rows"));
      expect(sent).toHaveLength(3);
      // Waits that double from 25 ms, each scaled by 0.5 to 1.5.
      const first = (sent[1] ?? 0) - (sent[0] ?? 0);
      const second = (sent[2] ?? 0) - (sent[1] ?? 0);
      expect(first).toBeGreaterThanOrEqual(12);
      expect(first).toBeLessThanOrEqual(38);
      expect(second).toBeGreaterThanOrEqual(25);
      expect(second).toBeLessThanOrEqual(75);
    }),
  );

  it.effect("gives up after the bound, as unavailable", () =>
    Effect.gen(function* () {
      const { sent, send } = statement(Array(10).fill(overloaded));

      const exit = yield* settle(TransientFailure.retrying(read, send));

      expect(sent).toHaveLength(1 + TransientFailure.retries);
      expect((sent[sent.length - 1] ?? 0) - (sent[0] ?? 0)).toBeLessThanOrEqual(
        Duration.toMillis(
          TransientFailure.longestWaitOver(TransientFailure.retries),
        ),
      );
      const failure = failureOf(exit);
      expect(failure).toBeInstanceOf(
        TransientFailure.ControlDatabaseUnavailable,
      );
      expect(failure).toMatchObject({
        transience: "NotApplied",
        attempts: 1 + TransientFailure.retries,
        cause: overloaded,
      });
    }),
  );

  it.effect(
    "waits longer for a lock: one that outlasts the ordinary bound still passes",
    () =>
      Effect.gen(function* () {
        // What CI's end-to-end run met: locked for six tries in a row.
        const held = new Error("D1_ERROR: database is locked: SQLITE_BUSY");
        const { sent, send } = statement(
          Array(1 + TransientFailure.retries).fill(held),
        );

        const exit = yield* settle(TransientFailure.retrying(write, send));

        expect(exit).toEqual(Exit.succeed("rows"));
        expect(sent).toHaveLength(2 + TransientFailure.retries);
      }),
  );

  it.effect("gives up on a lock too, after its own longer bound", () =>
    Effect.gen(function* () {
      const { sent, send } = statement(Array(20).fill(busy));

      const exit = yield* settle(TransientFailure.retrying(write, send));

      expect(TransientFailure.lockRetries).toBeGreaterThan(
        TransientFailure.retries,
      );
      expect(sent).toHaveLength(1 + TransientFailure.lockRetries);
      expect((sent[sent.length - 1] ?? 0) - (sent[0] ?? 0)).toBeLessThanOrEqual(
        Duration.toMillis(TransientFailure.longestWait),
      );
      expect(failureOf(exit)).toMatchObject({
        transience: "NotApplied",
        attempts: 1 + TransientFailure.lockRetries,
        cause: busy,
      });
    }),
  );

  it.effect(
    "counts by the failure just met: a lock, then one that is not",
    () =>
      Effect.gen(function* () {
        // Six locks, then overloaded: past the ordinary bound already.
        const { sent, send } = statement([
          ...Array(1 + TransientFailure.retries).fill(busy),
          overloaded,
          overloaded,
        ]);

        const exit = yield* settle(TransientFailure.retrying(read, send));

        expect(sent).toHaveLength(2 + TransientFailure.retries);
        expect(failureOf(exit)).toMatchObject({ cause: overloaded });
      }),
  );

  it.effect("says which database could not run it", () =>
    Effect.gen(function* () {
      const control = statement([connectionLost]);
      const usage = statement([connectionLost]);

      const fromControl = failureOf(
        yield* settle(TransientFailure.retrying(write, control.send)),
      );
      const fromUsage = failureOf(
        yield* settle(
          TransientFailure.retrying(
            { ...write, database: "Usage database" },
            usage.send,
          ),
        ),
      );

      expect(fromControl).toBeInstanceOf(
        TransientFailure.ControlDatabaseUnavailable,
      );
      expect(fromUsage).toBeInstanceOf(
        TransientFailure.ControlDatabaseUnavailable,
      );
      expect(
        (fromControl as TransientFailure.ControlDatabaseUnavailable).message,
      ).toMatch(/^The control database could not/);
      expect(
        (fromUsage as TransientFailure.ControlDatabaseUnavailable).message,
      ).toMatch(/^The Usage database could not/);
    }),
  );

  it.effect("does not send again an error that is not transient", () =>
    Effect.gen(function* () {
      const { sent, send } = statement([constraint]);

      const exit = yield* settle(TransientFailure.retrying(write, send));

      expect(sent).toHaveLength(1);
      expect(exit).toEqual(Exit.fail(constraint));
    }),
  );

  it.effect("does not send again a write whose outcome is unknown", () =>
    Effect.gen(function* () {
      const { sent, send } = statement([connectionLost]);

      const exit = yield* settle(TransientFailure.retrying(write, send));

      expect(sent).toHaveLength(1);
      expect(failureOf(exit)).toMatchObject({
        _tag: "ControlDatabaseUnavailable",
        transience: "OutcomeUnknown",
        attempts: 1,
      });
    }),
  );

  it.effect("sends again a read whose outcome is unknown", () =>
    Effect.gen(function* () {
      const { sent, send } = statement([connectionLost]);

      const exit = yield* settle(TransientFailure.retrying(read, send));

      expect(sent).toHaveLength(2);
      expect(exit).toEqual(Exit.succeed("rows"));
    }),
  );
});

describe("TransientFailure.isUnavailable", () => {
  const unavailable = new TransientFailure.ControlDatabaseUnavailable({
    message: "The control database could not run a statement. Try again.",
    transience: "NotApplied",
    attempts: 6,
    cause: busy,
  });

  it.effect("finds the database unavailable under what wrapped it", () =>
    Effect.sync(() => {
      const wrapped = new Error("Failed query", {
        cause: new Error("Failed to execute statement", { cause: unavailable }),
      });

      expect(TransientFailure.isUnavailable(unavailable)).toBe(true);
      expect(TransientFailure.isUnavailable(wrapped)).toBe(true);
    }),
  );

  it.effect("anything else, transient-sounding or not, is not", () =>
    Effect.sync(() => {
      for (const error of [
        constraint,
        // What a retry has not yet turned into `ControlDatabaseUnavailable`.
        busy,
        new Error("Expected a string", { cause: { cause: "deep" } }),
        undefined,
        null,
        "unavailable",
      ]) {
        expect(TransientFailure.isUnavailable(error)).toBe(false);
      }
    }),
  );
});
