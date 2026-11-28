/**
 * How `bun run generate` writes a migration of the control database: from
 * our tables in `schema.ts` only, never the sign-in system's
 * (`authTables.ts`), which Better Auth migrates itself.
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./migrations",
});
