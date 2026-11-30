/**
 * The Usage database, the ledger, as its repository sees it: a Drizzle
 * database whose queries are Effects, of the tables in `usageSchema.ts`.
 *
 * A service of its own beside `ControlDatabase`, because it is another D1
 * database: a Worker binds either, or both, and a repository written
 * against one cannot reach the other's tables. As on the control database,
 * D1 holds no transaction for a client, so every write here is a statement
 * that is harmless to repeat.
 */
import type { SQLiteEffectDatabase } from "drizzle-orm/sqlite-core/effect";
import { Context } from "effect";
import type { QueryEffect } from "./ControlDatabase.ts";
import type { relations } from "./usageSchema.ts";

export class UsageDatabase extends Context.Service<
  UsageDatabase,
  SQLiteEffectDatabase<QueryEffect, unknown, typeof relations>
>()("@durablehooks/d1/UsageDatabase") {}
