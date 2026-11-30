/**
 * The ledger's database, as the D1 implementation sees it: a Drizzle
 * database whose queries are Effects. Deployed, it is a D1 database bound
 * to the Worker (`LedgerResource.ts`); the tests give it SQLite in memory
 * with the same migrations. D1 holds no transaction, so nothing written
 * against it uses one.
 */
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors";
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect";
import type { SQLiteEffectDatabase } from "drizzle-orm/sqlite-core/effect";
import { Context } from "effect";
import type { relations } from "./schema.ts";

/** How a query's Effect is typed, on every Effect SQLite driver of Drizzle. */
export interface QueryEffect extends QueryEffectHKTBase {
  readonly error: EffectDrizzleQueryError;
  readonly context: never;
}

export class LedgerDatabase extends Context.Service<
  LedgerDatabase,
  SQLiteEffectDatabase<QueryEffect, unknown, typeof relations>
>()("acme/adapters/LedgerDatabase") {}
