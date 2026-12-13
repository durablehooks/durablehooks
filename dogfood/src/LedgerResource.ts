/**
 * The ledger as a piece of the stack: one D1 database, bound to the
 * Worker, with the migrations in `dogfood/migrations` applied when the
 * stack deploys.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect } from "effect";
import * as LedgerD1 from "@durablehooks/slack/LedgerD1";

/**
 * The path of the migrations from the workspace root, where `alchemy`
 * runs and reads them when it deploys.
 */
const migrations = "dogfood/migrations";

export const LedgerDb = Cloudflare.D1.Database("Ledger", { migrations });

/**
 * Binds the database to the Worker being constructed and gives the layer
 * of the ledger on it. For the Worker's outer Effect, with
 * `Cloudflare.D1.QueryDatabaseBinding` provided.
 */
export const bind = Effect.gen(function* () {
  const d1 = yield* Cloudflare.D1.QueryDatabase(LedgerDb);
  const db = yield* Drizzle.D1(d1);
  return LedgerD1.layer(db);
});
