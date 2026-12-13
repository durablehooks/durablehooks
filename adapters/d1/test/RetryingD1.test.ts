/**
 * The wrapped binding, as the drivers use it: `prepare(sql).bind(...)` then
 * an executor, and `batch`. A stand-in binding fails as it is told, so what
 * the wrapper sends again, and what it throws, can be seen. The delays are
 * real, and short: the policy itself is tested on a test clock in
 * `TransientFailure.test.ts`.
 *
 * Last, the binding under Drizzle, as a repository runs it: what a failure
 * looks like by the time it reaches the repository's caller.
 */
import { describe, expect } from "bun:test";
import type * as runtime from "@cloudflare/workers-types";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import * as D1Client from "@effect/sql-d1/D1Client";
import * as D1Drizzle from "drizzle-orm/effect-d1";
import { Effect } from "effect";
import * as RetryingD1 from "../src/RetryingD1.ts";
import { apiKeys, relations } from "../src/schema.ts";
import {
  ControlDatabaseUnavailable,
  isUnavailable,
} from "../src/TransientFailure.ts";

const overloaded = () =>
  new Error("D1_ERROR: D1 DB is overloaded. Too many requests queued.");
const connectionLost = () => new Error("D1_ERROR: Network connection lost.");

/**
 * A binding whose every execution fails with the next of these errors, then
 * succeeds; it records each statement it ran and the values bound to it.
 */
const binding = (failures: ReadonlyArray<Error>) => {
  const ran: Array<{ sql: string; values: ReadonlyArray<unknown> }> = [];
  let calls = 0;
  const execute = <A>(entry: (typeof ran)[number], result: A) => {
    ran.push(entry);
    const failure = failures[calls++];
    return failure === undefined
      ? Promise.resolve(result)
      : Promise.reject(failure);
  };
  const statement = (
    sql: string,
    values: ReadonlyArray<unknown> = [],
  ): runtime.D1PreparedStatement =>
    ({
      sql,
      values,
      bind: (...next: Array<unknown>) => statement(sql, next),
      all: () => execute({ sql, values }, { results: [{ sql }] }),
      run: () => execute({ sql, values }, { results: [] }),
      first: () => execute({ sql, values }, { sql }),
      raw: () => execute({ sql, values }, [[sql]]),
    }) as unknown as runtime.D1PreparedStatement;
  const database = {
    prepare: (sql: string) => statement(sql),
    exec: (sql: string) => execute({ sql, values: [] }, { count: 1 }),
    batch: (statements: Array<runtime.D1PreparedStatement>) =>
      execute(
        {
          sql: statements
            .map((s) => (s as unknown as { sql: string }).sql)
            .join("; "),
          values: [],
        },
        statements.map(() => ({ results: [] })),
      ),
  } as unknown as runtime.D1Database;
  return { ran, database };
};

const tryPromise = <A>(promise: () => Promise<A>) =>
  Effect.tryPromise({ try: promise, catch: (error) => error });

describe("RetryingD1.wrap", () => {
  it.live("sends a refused statement again, with its values", () =>
    Effect.gen(function* () {
      const { ran, database } = binding([overloaded()]);
      const db = RetryingD1.wrap(database);

      const result = yield* tryPromise(() =>
        db
          .prepare('insert into "api_keys" values (?, ?)')
          .bind("key_1", 2)
          .run(),
      );

      expect(result).toEqual({ results: [] } as never);
      expect(ran).toEqual([
        { sql: 'insert into "api_keys" values (?, ?)', values: ["key_1", 2] },
        { sql: 'insert into "api_keys" values (?, ?)', values: ["key_1", 2] },
      ]);
    }),
  );

  it.live("throws any other error as it came, after one try", () =>
    Effect.gen(function* () {
      const constraint = new Error("D1_ERROR: UNIQUE constraint failed");
      const { ran, database } = binding([constraint]);
      const db = RetryingD1.wrap(database);

      const thrown = yield* Effect.flip(
        tryPromise(() => db.prepare("select 1").all()),
      );

      expect(thrown).toBe(constraint);
      expect(ran).toHaveLength(1);
    }),
  );

  it.live(
    "does not repeat a write whose outcome is unknown, and says so in the driver's terms",
    () =>
      Effect.gen(function* () {
        const { ran, database } = binding([connectionLost()]);
        const db = RetryingD1.wrap(database, {
          unavailable: (error) => ({ status: 503, error }),
        });

        const thrown = yield* Effect.flip(
          tryPromise(() =>
            db.prepare('update "session" set "expiresAt" = ?').bind(1).run(),
          ),
        );

        expect(ran).toHaveLength(1);
        expect(thrown).toMatchObject({ status: 503 });
        expect((thrown as { error: unknown }).error).toBeInstanceOf(
          ControlDatabaseUnavailable,
        );
      }),
  );

  it.live(
    "repeats a batch of reads, sent as the binding's own statements",
    () =>
      Effect.gen(function* () {
        const { ran, database } = binding([connectionLost()]);
        const db = RetryingD1.wrap(database);

        yield* tryPromise(() =>
          db.batch([
            db.prepare("SELECT * FROM pragma_table_info(?)").bind("user"),
            db.prepare("SELECT * FROM pragma_table_info(?)").bind("session"),
          ]),
        );

        expect(ran.map((entry) => entry.sql)).toEqual([
          "SELECT * FROM pragma_table_info(?); SELECT * FROM pragma_table_info(?)",
          "SELECT * FROM pragma_table_info(?); SELECT * FROM pragma_table_info(?)",
        ]);
      }),
  );

  it.live(
    "does not repeat a batch with a write in it after an unknown outcome",
    () =>
      Effect.gen(function* () {
        const { ran, database } = binding([connectionLost()]);
        const db = RetryingD1.wrap(database);

        yield* Effect.flip(
          tryPromise(() =>
            db.batch([
              db.prepare("select 1"),
              db.prepare('delete from "session"'),
            ]),
          ),
        );

        expect(ran).toHaveLength(1);
      }),
  );

  it.live(
    "a refused write batch retries, but an ambiguous batch remains unavailable",
    () =>
      Effect.gen(function* () {
        for (const [failure, attempts] of [
          [overloaded(), 2],
          [connectionLost(), 1],
        ] as const) {
          const { ran, database } = binding([failure]);
          const db = RetryingD1.wrap(database);
          const batch = tryPromise(() =>
            db.batch([
              db.prepare("DELETE FROM organization WHERE id=?").bind("ws"),
            ]),
          ).pipe(failAs("Closure.commit"));
          if (attempts === 1)
            expect(isUnavailable(yield* Effect.flip(batch))).toBe(true);
          else yield* batch;
          expect(ran).toHaveLength(attempts);
        }
      }),
  );
  it.live("sends a script again only after it was refused", () =>
    Effect.gen(function* () {
      const refused = binding([overloaded()]);
      yield* tryPromise(() =>
        RetryingD1.wrap(refused.database).exec("create table t (x)"),
      );

      const lost = binding([connectionLost()]);
      const thrown = yield* Effect.flip(
        tryPromise(() => RetryingD1.wrap(lost.database).exec("select 1")),
      );

      expect(refused.ran).toHaveLength(2);
      // A script is a write, even one that only reads.
      expect(lost.ran).toHaveLength(1);
      expect(thrown).toBeInstanceOf(ControlDatabaseUnavailable);
    }),
  );
});

describe("a failure, as a repository's caller sees it", () => {
  /** Inserts a row through Drizzle on the wrapped binding, as `failAs` does. */
  const insertThrough = (failure: Error) => {
    const { database } = binding([failure]);
    return Effect.gen(function* () {
      const db = yield* D1Drizzle.makeWithDefaults({ relations });
      yield* db.insert(apiKeys).values({
        id: "key_1",
        environmentId: "env_1",
        name: "ci",
        hint: "dh_",
        secretHash: "hash",
        createdAt: 0,
      });
    }).pipe(
      failAs("ApiKeyRepository.add"),
      Effect.provide(D1Client.layer({ db: RetryingD1.wrap(database) })),
      Effect.flip,
    );
  };

  it.live("is unavailable when the database was", () =>
    Effect.gen(function* () {
      const failure = yield* insertThrough(connectionLost());

      expect(failure._tag).toBe("PersistenceError");
      expect(isUnavailable(failure)).toBe(true);
    }),
  );

  it.live("is not unavailable when the statement itself failed", () =>
    Effect.gen(function* () {
      const failure = yield* insertThrough(
        new Error("D1_ERROR: UNIQUE constraint failed: api_keys.secret_hash"),
      );

      expect(failure._tag).toBe("PersistenceError");
      expect(isUnavailable(failure)).toBe(false);
    }),
  );
});
