/**
 * The tables of one environment's database.
 *
 * Every environment has its own SQLite database with exactly these tables: a
 * Durable Object's storage when hosted, a file when local. Change this file,
 * then run `bun run generate` in this package and commit the new migration
 * with it. Migrations only ever add: each database migrates itself the next
 * time it is opened, so there is no moment when all of them can be changed
 * at once.
 */
import { defineRelations, sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * A BLOB column read and written as `Uint8Array`. Drizzle's own `blob` uses
 * Node's `Buffer`, which a Worker does not have.
 */
const bytes = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "blob",
  fromDriver: (value: unknown) =>
    value instanceof Uint8Array
      ? value
      : new Uint8Array(value as ArrayBufferLike),
});

export const requests = sqliteTable("requests", {
  /** `req_<ULID>`: sorts by time received, so it is also the list order. */
  id: text("id").primaryKey(),
  environmentId: text("environment_id").notNull(),
  /** Milliseconds since the Unix epoch. */
  receivedAt: integer("received_at").notNull(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  query: text("query").notNull(),
  headers: text("headers", { mode: "json" })
    .$type<Readonly<Record<string, string>>>()
    .notNull(),
  /** Copied out of `headers` so a list can show it without parsing them. */
  contentType: text("content_type"),
  /** Copied out of `body` so a list can show it without reading the body. */
  bodySize: integer("body_size").notNull(),
  body: bytes("body").notNull(),
});

/**
 * Every change to this database, in order. A row is written in the same
 * transaction as the change it records.
 */
export const changeLog = sqliteTable(
  "change_log",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    /** Milliseconds since the Unix epoch. */
    occurredAt: integer("occurred_at").notNull(),
    /** The event's tag, such as `RequestReceived`. */
    kind: text("kind").notNull(),
    /** The identifier of the thing the event is about. */
    subjectId: text("subject_id").notNull(),
    /** The event, JSON-encoded with its Schema. */
    payload: text("payload", { mode: "json" }).$type<unknown>().notNull(),
  },
  (table) => [index("change_log_subject_id").on(table.subjectId)],
);

/** The environment's routing: one row, replaced whole when it is applied. */
export const routing = sqliteTable("routing", {
  /** Always 1: an environment has exactly one routing definition. */
  id: integer("id").primaryKey(),
  /** Counts up with every definition applied. */
  version: integer("version").notNull(),
  /** Milliseconds since the Unix epoch. */
  appliedAt: integer("applied_at").notNull(),
  /** The definition, JSON-encoded with its Schema. */
  definition: text("definition", { mode: "json" }).$type<unknown>().notNull(),
});

export const deliveries = sqliteTable(
  "deliveries",
  {
    /** `dlv_<ULID>`: sorts by time created, so it is also the list order. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    requestId: text("request_id").notNull(),
    /** The destination's name when the delivery was created. */
    destination: text("destination").notNull(),
    /** The URL the delivery was created for. Routing may change later. */
    url: text("url").notNull(),
    /**
     * How long the destination is given to answer, in seconds, fixed when
     * the delivery was created. Deliveries from before destinations had a
     * timeout of their own were all given 30, which the default fills in.
     */
    timeoutSeconds: integer("timeout_seconds").notNull().default(30),
    /** `pending`, `delivered` or `failed`. */
    status: text("status").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
    /** Copied from the last attempt so a list can show it. */
    responseStatus: integer("response_status"),
    /**
     * While pending: when to put the delivery on the queue again if it is
     * still pending. Milliseconds since the Unix epoch.
     */
    dueAt: integer("due_at"),
    /** A dispatcher has the delivery to itself until this time. */
    claimedUntil: integer("claimed_until"),
  },
  (table) => [
    index("deliveries_request_id").on(table.requestId),
    // Only pending rows are in it, so the sweep's query stays small however
    // many deliveries an environment has settled.
    index("deliveries_pending_due_at")
      .on(table.dueAt)
      .where(sql`status = 'pending'`),
  ],
);

export const attempts = sqliteTable(
  "attempts",
  {
    /** `att_<ULID>`. */
    id: text("id").primaryKey(),
    deliveryId: text("delivery_id").notNull(),
    /** 1 for a delivery's first attempt. */
    number: integer("number").notNull(),
    /** Milliseconds since the Unix epoch. */
    startedAt: integer("started_at").notNull(),
    durationMillis: integer("duration_millis").notNull(),
    /** What came of it, JSON-encoded with its Schema. */
    outcome: text("outcome", { mode: "json" }).$type<unknown>().notNull(),
  },
  (table) => [index("attempts_delivery_id").on(table.deliveryId)],
);

export const relations = defineRelations({
  requests,
  changeLog,
  routing,
  deliveries,
  attempts,
});
