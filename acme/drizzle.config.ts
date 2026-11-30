/**
 * How `bun run generate` writes a migration of the ledger: from
 * `src/adapters/schema.ts`, into `migrations/`, which the stack applies to
 * the D1 database when it deploys (`src/LedgerResource.ts`).
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/adapters/schema.ts",
  out: "./migrations",
});
