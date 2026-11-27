/**
 * The tables of the control database that Durablehooks owns: the directory
 * of environments, and their API keys.
 *
 * The same database holds the sign-in system's tables (users, sessions,
 * organizations, members). Those are created and changed by that system and
 * are not declared here, so `drizzle-kit` never writes a migration for them:
 * see `authTables.ts` for the two this package reads.
 *
 * Change this file, then run `bun run generate` in this package and commit
 * the new migration with it. Migrations are applied when the stack is
 * deployed, and only ever add.
 */
import { defineRelations } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const environments = sqliteTable(
  "environments",
  {
    /** `env_<ULID>`: also the name of the environment's Durable Object. */
    id: text("id").primaryKey(),
    /** The sign-in system's organization that owns the environment. */
    workspaceId: text("workspace_id").notNull(),
    /** What the environment is called in its ingest address. */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("environments_slug").on(table.slug),
    index("environments_workspace_id").on(table.workspaceId),
  ],
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    /** `key_<ULID>`. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    name: text("name").notNull(),
    /** The start of the secret, shown to tell keys apart. */
    hint: text("hint").notNull(),
    /** SHA-256 of the secret, in hex. The secret itself is never stored. */
    secretHash: text("secret_hash").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (table) => [
    uniqueIndex("api_keys_secret_hash").on(table.secretHash),
    index("api_keys_environment_id").on(table.environmentId),
  ],
);

export const relations = defineRelations({ environments, apiKeys });
