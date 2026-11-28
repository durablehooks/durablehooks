/**
 * The control database as a piece of the stack: one D1 database, bound to
 * each Worker that reads the directory.
 *
 * Every statement goes through `RetryingD1`, which sends it again after a
 * failure that should pass, such as the database being busy.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect } from "effect";
import * as RetryingD1 from "./RetryingD1.ts";
import { relations } from "./schema.ts";

/**
 * The path of the migrations from the workspace root, where `alchemy` runs
 * and reads them when it deploys.
 */
const migrations = "adapters/d1/migrations";

/**
 * Stored in the EU, as the environment objects and the dispatch queue are
 * (`apps/environment/src/Jurisdiction.ts`, which an adapter cannot import).
 * Changing it replaces the database: a new, empty one.
 */
const jurisdiction = "eu";

export const Control = Cloudflare.D1.Database("Control", {
  migrations,
  jurisdiction,
});

/**
 * Binds the database to the Worker being constructed and gives its Drizzle
 * database. For a Worker's outer Effect, with
 * `Cloudflare.D1.QueryDatabaseBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(Control);
  return yield* Drizzle.D1(
    Effect.map(d1.raw, (raw) => RetryingD1.wrap(raw)),
    {
      relations,
    },
  );
});
