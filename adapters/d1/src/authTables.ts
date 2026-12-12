/**
 * The tables of the sign-in system that this package reads: Better Auth's
 * `organization`, `member`, `invitation`, `user` and `session`. Better Auth creates and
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
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Schema, SchemaTransformation } from "effect";

/*
 * Better Auth's Kysely adapter treats D1 as SQLite, which it says cannot
 * hold dates, so it writes every date as ISO 8601 text (in a column of type
 * `date`). The date columns are declared as text for that reason: read as
 * stored, decoded with `StoredDate` where they are used, and ordered as
 * text, which for ISO 8601 in UTC is the order in time.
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

/**
 * An invitation to an organization, from its plugin. `role` may be empty
 * where the plugin allows it; `status` is `pending`, `accepted`,
 * `rejected` or `canceled`. Only read here: the sign-in system writes it.
 */
export const invitation = sqliteTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organizationId").notNull(),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").notNull(),
  expiresAt: text("expiresAt").notNull(),
  createdAt: text("createdAt").notNull(),
  inviterId: text("inviterId").notNull(),
});

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  /** A boolean, which SQLite keeps as 1 or 0. */
  emailVerified: integer("emailVerified").notNull(),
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
  // Drizzle reads integer milliseconds as bigint on Bun SQLite.
  Schema.BigInt.pipe(
    Schema.decodeTo(
      Schema.DateTimeUtcFromMillis,
      SchemaTransformation.transform({ decode: Number, encode: BigInt }),
    ),
  ),
]);
