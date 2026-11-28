/**
 * The tables of the sign-in system that this package reads: Better Auth's
 * `organization`, `member`, `user` and `session`. Better Auth creates and
 * migrates them; they are declared here only so they can be read (and, for
 * the control plane, a person's sessions deleted) with one statement each,
 * and they are deliberately outside `schema.ts` so no migration of ours
 * ever touches them.
 *
 * Better Auth writes its dates as ISO 8601 text on SQLite, so they are
 * declared as text, decoded with `StoredDate` where they are read, and
 * sort correctly as text. A session's `token` is not declared: nothing here
 * may read it.
 */
import { Schema } from "effect";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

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
  createdAt: text("createdAt").notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  userId: text("userId").notNull(),
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
  expiresAt: text("expiresAt").notNull(),
  userAgent: text("userAgent"),
});

/**
 * A date as the sign-in system stored it: text on SQLite, and milliseconds
 * since the Unix epoch where a driver keeps dates as numbers.
 */
export const StoredDate = Schema.Union([
  Schema.DateTimeUtcFromString,
  Schema.DateTimeUtcFromMillis,
]);
