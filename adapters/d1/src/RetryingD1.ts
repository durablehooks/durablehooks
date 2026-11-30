/**
 * A D1 binding that tries a statement again after a transient failure
 * (`TransientFailure.ts`), and is otherwise the binding it wraps.
 *
 * It wraps the binding itself, below every driver, because two drivers use
 * the control database: Drizzle, through `@effect/sql-d1`, for our tables,
 * and Better Auth, through its Kysely D1 dialect, for its own. Both reach
 * it only through `prepare(sql).bind(...).all()` (or `.raw()`, `.run()`,
 * `.first()`) and `batch(...)`, so wrapping those gives every statement the
 * same treatment, in one place, without either driver knowing.
 *
 * A batch is one transaction: it may be sent again after it was refused,
 * and after an unknown outcome only when every statement in it reads.
 * Sessions (`withSession`) and `dump` are passed through untouched: nothing
 * here uses them.
 */
import type * as runtime from "@cloudflare/workers-types";
import { Effect } from "effect";
import * as TransientFailure from "./TransientFailure.ts";

export interface Options {
  /** Runs an Effect to a Promise. Tests give one with their own services. */
  readonly run?: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  /**
   * What is thrown in place of `ControlDatabaseUnavailable`, for a driver
   * that answers only its own kind of error with a status: Better Auth
   * answers an `APIError` with its status and turns anything else into 500.
   */
  readonly unavailable?: (
    error: TransientFailure.ControlDatabaseUnavailable,
  ) => unknown;
  /**
   * What the log and the error call the database: the control database
   * unless given. Only words: every database is retried the same way.
   */
  readonly database?: string;
}

/** How one wrapped binding sends a statement. */
type Run = <A>(
  sql: string,
  read: boolean,
  attempt: () => Promise<A>,
) => Promise<A>;

const runner =
  (options: Options): Run =>
  (sql, read, attempt) =>
    (options.run ?? Effect.runPromise)(
      TransientFailure.retrying(
        { sql, read, database: options.database },
        Effect.tryPromise({ try: attempt, catch: (error) => error }),
      ).pipe(
        Effect.mapError((error) =>
          error instanceof TransientFailure.ControlDatabaseUnavailable &&
          options.unavailable !== undefined
            ? options.unavailable(error)
            : error,
        ),
      ),
    );

/** Where a wrapped statement keeps the binding's own. */
const inner = Symbol.for("@durablehooks/d1/RetryingD1/inner");

class RetryingStatement {
  readonly [inner]: runtime.D1PreparedStatement;
  readonly sql: string;
  private readonly runner: Run;

  constructor(
    statement: runtime.D1PreparedStatement,
    sql: string,
    runner: Run,
  ) {
    this[inner] = statement;
    this.sql = sql;
    this.runner = runner;
  }

  private get read() {
    return TransientFailure.isRead(this.sql);
  }

  bind(...values: Array<unknown>): RetryingStatement {
    return new RetryingStatement(
      this[inner].bind(...values),
      this.sql,
      this.runner,
    );
  }

  first<T>(column?: string): Promise<T | null> {
    const statement = this[inner];
    return this.runner(this.sql, this.read, () =>
      column === undefined
        ? statement.first<T & Record<string, unknown>>()
        : statement.first<T>(column),
    );
  }

  run<T>(): Promise<runtime.D1Result<T>> {
    const statement = this[inner];
    return this.runner(this.sql, this.read, () =>
      statement.run<T & Record<string, unknown>>(),
    );
  }

  all<T>(): Promise<runtime.D1Result<T>> {
    const statement = this[inner];
    return this.runner(this.sql, this.read, () =>
      statement.all<T & Record<string, unknown>>(),
    );
  }

  raw<T>(options?: {
    columnNames?: boolean;
  }): Promise<Array<T> | [Array<string>, ...Array<T>]> {
    const statement = this[inner];
    return this.runner<Array<T> | [Array<string>, ...Array<T>]>(
      this.sql,
      this.read,
      () =>
        options?.columnNames === true
          ? statement.raw<T>({ columnNames: true })
          : statement.raw<T>(),
    );
  }
}

const unwrap = (
  statement: runtime.D1PreparedStatement,
): runtime.D1PreparedStatement =>
  statement instanceof RetryingStatement ? statement[inner] : statement;

const sqlOf = (statement: runtime.D1PreparedStatement): string =>
  statement instanceof RetryingStatement ? statement.sql : "";

/** The binding, with every statement and batch sent through the retry. */
export const wrap = (
  database: runtime.D1Database,
  options: Options = {},
): runtime.D1Database => {
  const run = runner(options);
  const wrapped = {
    prepare: (sql: string) =>
      new RetryingStatement(database.prepare(sql), sql, run),
    batch: <T>(statements: Array<runtime.D1PreparedStatement>) => {
      const sql = statements.map(sqlOf);
      // A statement made elsewhere has no SQL here, and counts as a write.
      return run(sql.join("; "), sql.every(TransientFailure.isRead), () =>
        database.batch<T>(statements.map(unwrap)),
      );
    },
    // A script of any number of statements: treated as a write, so it is
    // sent again only after a refusal.
    exec: (sql: string) => run(sql, false, () => database.exec(sql)),
    withSession: (
      constraintOrBookmark?: Parameters<runtime.D1Database["withSession"]>[0],
    ) => database.withSession(constraintOrBookmark),
    dump: () => database.dump(),
  };
  return wrapped as unknown as runtime.D1Database;
};
