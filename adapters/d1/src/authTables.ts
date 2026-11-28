/**
 * The tables of the sign-in system that this package reads: Better Auth's
 * `organization`, `member` and `user`. Better Auth creates and migrates
 * them; they are declared here only so membership can be read with one
 * indexed query, and they are deliberately outside `schema.ts` so no
 * migration of ours ever touches them.
 */
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/*
 * Better Auth's Kysely adapter treats D1 as SQLite, which it says cannot
 * hold dates, so it writes every date as ISO 8601 text (in a column of type
 * `date`). The `createdAt` columns are declared as text for that reason:
 * read as stored, decoded where they are used (`WorkspaceMembership.ts`),
 * and ordered as text, which for ISO 8601 in UTC is the order in time.
 */

export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: text("createdAt").notNull(),
});

export const member = sqliteTable("member", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull(),
  userId: text("userId").notNull(),
  role: text("role").notNull(),
  createdAt: text("createdAt").notNull(),
});

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});
