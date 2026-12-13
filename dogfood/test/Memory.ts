/**
 * The ledger the tests run on: the real statements (`LedgerD1.ts`) on
 * SQLite in memory, with the committed migrations applied, so each layer
 * built is a fresh, empty ledger.
 */
import { fileURLToPath } from "node:url";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { Effect, Layer } from "effect";
import * as LedgerD1 from "@durablehooks/slack/LedgerD1";

const migrationsFolder = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const db = yield* BunDrizzle.makeWithDefaults();
    yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
    return LedgerD1.layer(db);
  }),
).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" })));
