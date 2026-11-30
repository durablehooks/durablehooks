/**
 * The Usage database as a piece of the stack: a second D1 database, the
 * ledger, beside `Control`, with its own migrations folder. The meter
 * Worker writes it and the admin Worker reads it; nothing yields it yet.
 *
 * Each D1 database keeps its own record of the migrations applied to it
 * (Alchemy's `__alchemy_migrations` table, in that database), so the two
 * folders never meet. Every statement goes through `RetryingD1`, as the
 * control database's do.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect } from "effect";
import * as RetryingD1 from "./RetryingD1.ts";
import { relations } from "./usageSchema.ts";

/**
 * The path of the migrations from the workspace root, where `alchemy` runs
 * and reads them when it deploys.
 */
const migrations = "adapters/d1/usage-migrations";

/**
 * Stored in the EU, as the control database is. A jurisdiction is set only
 * when a database is created: changing it replaces the database with a
 * new, empty one.
 */
const jurisdiction = "eu";

export const Usage = Cloudflare.D1.Database("Usage", {
  migrations,
  jurisdiction,
});

/**
 * Binds the database to the Worker being constructed and gives its Drizzle
 * database. For a Worker's outer Effect, with
 * `Cloudflare.D1.QueryDatabaseBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(Usage);
  return yield* Drizzle.D1(
    Effect.map(d1.raw, (raw) => RetryingD1.wrap(raw)),
    {
      relations,
    },
  );
});
