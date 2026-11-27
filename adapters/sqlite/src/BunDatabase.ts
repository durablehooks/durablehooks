/**
 * The environment database on Bun's built-in SQLite: a file, or memory for
 * tests. It applies the committed migrations before anything can query it.
 */
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { Effect, Layer } from "effect";
import { Database } from "./Database.ts";
import { migrationsFolder } from "./migrations.ts";
import { relations } from "./schema.ts";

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
      const db = yield* BunDrizzle.makeWithDefaults({ relations });
      // A database that cannot be migrated is unusable, and nothing that
      // depends on it could handle that, so it is a defect.
      yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
      return db;
    }),
  ).pipe(Layer.provide(SqliteClient.layer({ filename: options.filename })));
