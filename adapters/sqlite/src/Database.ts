/**
 * One environment's database, as the repositories see it: a Drizzle database
 * whose queries are Effects.
 *
 * Each host provides it over its own SQLite. The environment object provides
 * it over Durable Object storage, and `BunDatabase` over a file or memory.
 * Repositories are written once against this service and run on both.
 */
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors";
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect";
import type { SQLiteEffectDatabase } from "drizzle-orm/sqlite-core/effect";
import { Context } from "effect";
import type { relations } from "./schema.ts";

/**
 * How a query's Effect is typed. Every Effect SQLite driver of Drizzle uses
 * this shape, which is what lets one repository run on all of them.
 */
export interface QueryEffect extends QueryEffectHKTBase {
  readonly error: EffectDrizzleQueryError;
  readonly context: never;
}

export class Database extends Context.Service<
  Database,
  SQLiteEffectDatabase<QueryEffect, unknown, typeof relations>
>()("@durablehooks/sqlite/Database") {}
