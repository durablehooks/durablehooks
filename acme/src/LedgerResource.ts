/**
 * The ledger as a piece of the stack: one D1 database, in Acme's own
 * account, bound to Acme's Worker, with the migrations in `acme/migrations`
 * applied when the stack deploys.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect } from "effect";
import { relations } from "./adapters/schema.ts";

/**
 * The path of the migrations from the workspace root, where `alchemy`
 * runs and reads them when it deploys: the stack is always run from there
 * (`bun alchemy deploy acme/acme.run.ts`).
 */
const migrations = "acme/migrations";

export const LedgerDb = Cloudflare.D1.Database("Ledger", { migrations });

/**
 * Binds the database to the Worker being constructed and gives its
 * Drizzle database. For the Worker's outer Effect, with
 * `Cloudflare.D1.QueryDatabaseBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(LedgerDb);
  return yield* Drizzle.D1(d1, { relations });
});
