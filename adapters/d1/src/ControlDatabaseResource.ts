/**
 * The control database as a piece of the stack: one D1 database, bound to
 * each Worker that reads the directory.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect } from "effect";
import { relations } from "./schema.ts";

/**
 * The path of the migrations from the workspace root, where `alchemy` runs
 * and reads them when it deploys.
 */
const migrations = "adapters/d1/migrations";

export const Control = Cloudflare.D1.Database("Control", { migrations });

/**
 * Binds the database to the Worker being constructed and gives its Drizzle
 * database. For a Worker's outer Effect, with
 * `Cloudflare.D1.QueryDatabaseBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(Control);
  return yield* Drizzle.D1(d1, { relations });
});
