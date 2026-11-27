/**
 * The control database, as the repositories see it: a Drizzle database whose
 * queries are Effects.
 *
 * Hosted, it is a Cloudflare D1 database. D1 has no transactions a client
 * can hold open, so nothing written against this service uses one: every
 * repository method is a single statement.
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

export class ControlDatabase extends Context.Service<
  ControlDatabase,
  SQLiteEffectDatabase<QueryEffect, unknown, typeof relations>
>()("@durablehooks/d1/ControlDatabase") {}
