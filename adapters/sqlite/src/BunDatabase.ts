/**
 * The environment database on Bun's built-in SQLite: a file, or memory for
 * tests. It applies the committed migrations before anything can query it.
 *
 * It refuses a statement that binds more values than a Durable Object's
 * SQLite allows (`BoundParameters.maxBoundParameters`), though Bun's own
 * limit is far higher: the repositories' tests run here, and without this
 * a statement that fails deployed would pass them all.
 */
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { EffectLogger } from "drizzle-orm/effect-core";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { Effect, Layer } from "effect";
import { maxBoundParameters } from "./BoundParameters.ts";
import { Database } from "./Database.ts";
import { migrationsFolder } from "./migrations.ts";
import { relations } from "./schema.ts";

/**
 * Drizzle shows its logger every statement, with its values, before it
 * runs it: the one place to refuse what workerd would. Refused as a defect,
 * as the logger may not fail, and as a mistake in a repository is one.
 */
const DurableObjectLimit = Layer.succeed(EffectLogger, {
  logQuery: (query, params) =>
    params.length > maxBoundParameters
      ? Effect.die(
          new Error(
            `too many SQL variables (${params.length} > ${maxBoundParameters}, a Durable Object's limit): ${query.slice(0, 120)}`,
          ),
        )
      : Effect.void,
});

/**
 * **Example** (A fresh database per test)
 *
 * ```ts
 * const TestDatabase = BunDatabase.layer({ filename: ":memory:" })
 * ```
 */
export const layer = (options: {
  /** A path, or `":memory:"` for a database that lives as long as the Layer. */
  readonly filename: string;
}) =>
  Layer.effect(
    Database,
    Effect.gen(function* () {
      const db = yield* BunDrizzle.make({ relations }).pipe(
        Effect.provide(DurableObjectLimit),
        Effect.provide(BunDrizzle.DefaultServices),
      );
      // A database that cannot be migrated is unusable, and nothing that
      // depends on it could handle that, so it is a defect.
      yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
      return db;
    }),
  ).pipe(Layer.provide(SqliteClient.layer({ filename: options.filename })));
