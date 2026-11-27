/**
 * The two tables of the sign-in system that this package reads: Better
 * Auth's `organization` and `member`. Better Auth creates and migrates them;
 * they are declared here only so membership can be read with one indexed
 * query, and they are deliberately outside `schema.ts` so no migration of
 * ours ever touches them.
 */
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
});

export const member = sqliteTable("member", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull(),
  userId: text("userId").notNull(),
  role: text("role").notNull(),
});
