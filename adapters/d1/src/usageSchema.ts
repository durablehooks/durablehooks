/**
 * The tables of the Usage database, the ledger: every environment's usage
 * by the hour, as its object reported it, and what is derived from that
 * (docs/usage.md, section 3).
 *
 * A database of its own, not the control database: D1 runs one query at a
 * time, and sign-in and ingest's lookups must not wait behind metering. So
 * it has its own migrations (`usage-migrations`, written by
 * `bun run generate:usage` from this file alone) and its own binding
 * (`UsageDatabaseResource.ts`).
 *
 * A meter is a row, not a column, and its name is any text: a meter an
 * object starts counting later is stored with no change here. Times are
 * milliseconds since the Unix epoch, an hour or a day by its start in UTC.
 */
import { defineRelations } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * Every environment the ledger has heard of, and the workspace it belongs
 * to. The workspace is stored once and kept, so a deleted environment's
 * usage still has an owner; every question by workspace joins through
 * here, so one attributed late is attributed everywhere at once.
 */
export const usageEnvironments = sqliteTable(
  "usage_environments",
  {
    environmentId: text("environment_id").primaryKey(),
    /**
     * The sign-in system's organization that owns it; `NULL` while the
     * directory has no row for it (sign-in off, or not asked yet).
     */
    workspaceId: text("workspace_id"),
    /** When the first report it sent was sent; `NULL` until one is noted. */
    firstReportAt: integer("first_report_at"),
    /** When the newest report it sent was sent. */
    lastReportAt: integer("last_report_at"),
    /** The newest reading of its database's size, in bytes. */
    storageBytes: integer("storage_bytes"),
    /** When that reading was taken (the report's `sentAt`). */
    storageReadAt: integer("storage_read_at"),
    /** When its final report was sent, as it was being deleted. */
    finalReportAt: integer("final_report_at"),
  },
  (table) => [
    index("usage_environments_workspace_id").on(table.workspaceId),
    // The largest readings first, ties by identifier, read off the index.
    index("usage_environments_storage_bytes").on(
      table.storageBytes,
      table.environmentId,
    ),
  ],
);

/**
 * An environment's total of one meter for one hour, at the version of the
 * hour its object reported last. Only hours with activity have rows.
 */
export const usageHourly = sqliteTable(
  "usage_hourly",
  {
    environmentId: text("environment_id").notNull(),
    hour: integer("hour").notNull(),
    meter: text("meter").notNull(),
    quantity: integer("quantity").notNull(),
    /** The version of the hour these totals came with. */
    version: integer("version").notNull(),
    /** When the row last changed. */
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.hour, table.meter] }),
    // Every environment's hours in a range: totals and series for all.
    index("usage_hourly_hour").on(table.hour),
    // One meter's hours in a range: ranking by a meter.
    index("usage_hourly_meter_hour").on(table.meter, table.hour),
  ],
);

/** An environment's total of one meter for one UTC day, recomputed from the hours. */
export const usageDaily = sqliteTable(
  "usage_daily",
  {
    environmentId: text("environment_id").notNull(),
    day: integer("day").notNull(),
    meter: text("meter").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.environmentId, table.day, table.meter] }),
    index("usage_daily_day").on(table.day),
    index("usage_daily_meter_day").on(table.meter, table.day),
  ],
);

/** The largest reading of an environment's database size on one UTC day. */
export const usageStorageDaily = sqliteTable(
  "usage_storage_daily",
  {
    environmentId: text("environment_id").notNull(),
    day: integer("day").notNull(),
    storageBytes: integer("storage_bytes").notNull(),
  },
  (table) => [primaryKey({ columns: [table.environmentId, table.day] })],
);

/**
 * Reports that could not be recorded, kept so the control plane can say
 * that reporting is failing. A report holds only counts.
 */
export const usageDeadLetters = sqliteTable(
  "usage_dead_letters",
  {
    /** The queue's identifier of the message, so keeping it twice keeps one. */
    id: text("id").primaryKey(),
    /** When it was kept. */
    at: integer("at").notNull(),
    /** The environment it came from, if that could be read from it. */
    environmentId: text("environment_id"),
    reason: text("reason").notNull(),
    /** The message as it arrived. */
    message: text("message").notNull(),
  },
  (table) => [index("usage_dead_letters_at").on(table.at, table.id)],
);

/** Monotone counters for an anniversary period. Closed totals are immutable. */
export const billingPeriods = sqliteTable(
  "billing_periods",
  {
    subscriptionId: text("subscription_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    start: integer("start").notNull(),
    end: integer("end").notNull(),
    plan: text("plan").notNull(),
    allowance: integer("allowance").notNull(),
    closed: integer("closed"),
    checked: integer("checked").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.start] }),
    index("billing_periods_due").on(t.checked),
  ],
);

export const billingExports = sqliteTable(
  "billing_exports",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    start: integer("start").notNull(),
    plan: text("plan").notNull(),
    quantity: integer("quantity").notNull(),
    sent: integer("sent"),
  },
  (t) => [index("billing_exports_period").on(t.workspaceId, t.start)],
);

export const billingMail = sqliteTable("billing_mail", {
  id: text("id").primaryKey(),
  claimed: integer("claimed").notNull(),
  sent: integer("sent"),
});

/** A queue receipt is also the count. Redelivery cannot increment twice.
 * Only the transport ID, UTC hour and one of two fixed labels are retained. */
export const productCounts = sqliteTable(
  "product_counts",
  {
    id: text("id").primaryKey(),
    hour: integer("hour").notNull(),
    label: text("label").notNull(),
  },
  (t) => [index("product_counts_hour").on(t.hour)],
);

/** Freeze an hour before sending it, including the event UUIDs for retries. */
export const productExports = sqliteTable("product_exports", {
  hour: integer("hour").primaryKey(),
  events: text("events").notNull(),
  sent: integer("sent").notNull().default(0),
});

/** One claim per workspace for the Growth cohort lifetime. An environment
 * deletion must not turn the next successful delivery into another first. */
export const productActivations = sqliteTable(
  "product_activations",
  {
    workspaceId: text("workspace_id").primaryKey(),
    hour: integer("hour").notNull(),
  },
  (t) => [index("product_activations_hour").on(t.hour)],
);

export const relations = defineRelations({
  productActivations,
  productCounts,
  productExports,
  billingPeriods,
  billingExports,
  billingMail,
  usageEnvironments,
  usageHourly,
  usageDaily,
  usageStorageDaily,
  usageDeadLetters,
});
