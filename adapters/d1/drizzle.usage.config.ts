/**
 * How `bun run generate:usage` writes a migration of the Usage database,
 * the ledger: from `usageSchema.ts` only, into its own folder, apart from
 * the control database's (`drizzle.config.ts`). The two are separate D1
 * databases, each migrated from its own folder when the stack deploys.
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/usageSchema.ts",
  out: "./usage-migrations",
});
