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
  primaryKey,
  uniqueIndex,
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

export const requests = sqliteTable(
  "requests",
  {
    /** `req_<ULID>`: sorts by time received, so it is also the list order. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    /** Milliseconds since the Unix epoch. */
    receivedAt: integer("received_at").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    query: text("query").notNull(),
    /**
     * The source the path named when the request was received. `NULL` when
     * it named none, and on requests from before sources were recorded.
     */
    source: text("source"),
    headers: text("headers", { mode: "json" })
      .$type<Readonly<Record<string, string>>>()
      .notNull(),
    /** Copied out of `headers` so a list can show it without parsing them. */
    contentType: text("content_type"),
    /** Copied out of `body` so a list can show it without reading the body. */
    bodySize: integer("body_size").notNull(),
    /**
     * How many deliveries the request has: those routing gave it when it was
     * stored, and any a replay has given it since, added in the same
     * transaction. 0 for a request that has been sent nowhere.
     */
    deliveryCount: integer("delivery_count").notNull().default(0),
    body: bytes("body").notNull(),
    /**
     * The verdict on who sent it (docs/signatures.md): `verified`,
     * `failed`, or `NULL` when its source does not verify, as on every
     * request stored before verdicts were. The columns below are `NULL`
     * with it.
     */
    verification: text("verification", { enum: ["verified", "failed"] }),
    /** `enforce` (a failed one is held) or `report`. */
    verificationMode: text("verification_mode", {
      enum: ["enforce", "report"],
    }),
    /** Why it failed: the failure reason's tag. `NULL` when verified. */
    verificationReason: text("verification_reason"),
    /**
     * The scheme's name and the whole check, the steps a person is shown,
     * as JSON the caller wrote: `{ "scheme": ..., "check": ... }`.
     */
    verificationDetail: text("verification_detail", { mode: "json" }).$type<{
      readonly scheme: string;
      readonly check: unknown;
    }>(),
    /** A test event, sent by Durablehooks rather than a sender. */
    test: integer("test", { mode: "boolean" }).notNull().default(false),
    /**
     * What it says it is about (`EventType.ts` in the delivery context),
     * read from its headers and body when it was received. `NULL` when
     * nothing said, and on requests stored before it was read.
     */
    eventType: text("event_type"),
    publishKey: text("publish_key"),
  },
  (table) => [
    uniqueIndex("requests_publish_key")
      .on(table.publishKey)
      .where(sql`publish_key IS NOT NULL`),
    // A list narrowed to one source, newest first.
    index("requests_source_id").on(table.source, table.id),
    // Only requests that have no delivery are in it, so listing them stays
    // cheap however many requests an environment has. A replay that gives
    // one a delivery takes it out. A held request has none, so it is here.
    index("requests_unrouted")
      .on(table.id)
      .where(sql`delivery_count = 0`),
    // Only requests that failed verification, held or reported, newest
    // first: the list narrowed to them, and checking them again. Small
    // however many verified requests an environment has.
    index("requests_failed_verification")
      .on(table.id)
      .where(sql`verification = 'failed'`),
    // The same requests by source, newest first: when each source last
    // failed, and why, one seek per source.
    index("requests_failed_verification_source")
      .on(table.source, table.id)
      .where(sql`verification = 'failed'`),
    // Only the held requests (failed under `enforce`), newest first:
    // checking them again, a hundred at a time, however many requests an
    // environment has, and however many failed under `report`.
    index("requests_held")
      .on(table.id)
      .where(sql`verification = 'failed' AND verification_mode = 'enforce'`),
    // The same by source: checking one source's again, and how many of a
    // source's are held now.
    index("requests_held_source")
      .on(table.source, table.id)
      .where(sql`verification = 'failed' AND verification_mode = 'enforce'`),
  ],
);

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

/**
 * The environment's routing: one row, replaced with each version, whether
 * applied whole or connected one destination at a time.
 */
export const routing = sqliteTable("routing", {
  /** Always 1: an environment has exactly one routing definition. */
  id: integer("id").primaryKey(),
  /** Counts up with every definition applied. */
  version: integer("version").notNull(),
  /** Milliseconds since the Unix epoch. */
  appliedAt: integer("applied_at").notNull(),
  /** The definition, JSON-encoded with its Schema. */
  endpointGenerations: text("endpoint_generations", {
    mode: "json",
  }).$type<unknown>(),
  definition: text("definition", { mode: "json" }).$type<unknown>().notNull(),
  /**
   * What was added one at a time since a definition was last applied
   * whole (`Added` in the routing context), JSON-encoded with its Schema.
   * `NULL` on routing stored before it, read as nothing added.
   */
  added: text("added", { mode: "json" }).$type<unknown>(),
});

/**
 * Whether the environment is paused: one row while it is, none while it is
 * not. A paused environment accepts no webhook and sends nothing.
 */
export const pause = sqliteTable("pause", {
  /** Always 1: an environment is paused once or not at all. */
  id: integer("id").primaryKey(),
  /** When it was paused. Milliseconds since the Unix epoch. */
  pausedAt: integer("paused_at").notNull(),
});

/**
 * The limits the environment was last told (docs/billing.md, "Where it is
 * decided"): one row, once it has been told any, replaced whole each time
 * they change. No row is the same as nothing: refuse nothing, and keep
 * history as the deployment says. Each column is `NULL` for "none".
 */
export const limits = sqliteTable("limits", {
  decision: text("decision"),
  /** Always 1. */
  id: integer("id").primaryKey(),
  /** Every sender's webhook is refused until then. Milliseconds. */
  refuseUntil: integer("refuse_until"),
  /** A webhook that would be held is not kept until then. Milliseconds. */
  refuseHeldUntil: integer("refuse_held_until"),
  /**
   * How many days a request is kept once received; `NULL`, as the
   * deployment's retention says.
   */
  historyDays: integer("history_days"),
});

export const deliveries = sqliteTable(
  "deliveries",
  {
    /** `dlv_<ULID>`: sorts by time created, so it is also the list order. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    requestId: text("request_id").notNull(),
    /** Copied from the request so deliveries can be counted by source. */
    source: text("source"),
    /** The destination's name: fixed, as the delivery is one per name. */
    destination: text("destination").notNull(),
    /** Existing publication acknowledged by this route under another key.
     * Retained with the incoming delivery, including across replay. */
    publicationId: text("publication_id"),
    queuedVersion: integer("queued_version"),
    queuedSubscribers: text("queued_subscribers", { mode: "json" }).$type<
      ReadonlyArray<string>
    >(),
    endpointGeneration: integer("endpoint_generation"),
    /** Explicit subscriber limit at creation or the last hand-out. */
    endpointRetryLimit: integer("endpoint_retry_limit"),
    /**
     * Where the next attempt goes: the destination's URL when the delivery
     * was created, or when it was last handed out if routing had changed it
     * by then. Each attempt keeps the URL it went to.
     */
    url: text("url").notNull(),
    /**
     * How long the destination is given to answer, in seconds, kept as
     * `url` is. Deliveries from before destinations had a timeout of their
     * own were all given 30, which the default fills in.
     */
    timeoutSeconds: integer("timeout_seconds").notNull().default(30),
    /**
     * Who sends it, fixed when the delivery was created: `dispatch`, the
     * dispatcher Worker, or `listen`, a machine running `dh listen`.
     * Deliveries from before there was a choice all went through the
     * dispatcher, which the default fills in.
     */
    via: text("via").notNull().default("dispatch"),
    /** `pending`, `delivered`, `failed` or `cancelled`. */
    status: text("status").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
    /**
     * When the next attempt may be made: milliseconds since the Unix epoch.
     * Moved to the end of a wait for a retry, and to now by a replay.
     * `NULL` on deliveries from before retries, which read as `created_at`.
     */
    readyAt: integer("ready_at"),
    /** How many attempts have been recorded. */
    attemptCount: integer("attempt_count").notNull().default(0),
    /** Automatic retries scheduled since the delivery was last opened. */
    retries: integer("retries").notNull().default(0),
    /** Copied from the last attempt: `Responded`, `Unreachable`, `TimedOut`. */
    lastOutcome: text("last_outcome"),
    /** Copied from the last attempt so a list can show it. */
    lastDurationMillis: integer("last_duration_millis"),
    /** Copied from the last attempt so a list can show it. */
    responseStatus: integer("response_status"),
    /**
     * While pending: when to put the delivery on the queue again if it is
     * still pending. Milliseconds since the Unix epoch.
     */
    dueAt: integer("due_at"),
    /** A dispatcher has the delivery to itself until this time. */
    claimedUntil: integer("claimed_until"),
    /**
     * Last hand-out, even after its lease ends. Only a new row ("fresh")
     * can be handed to an unversioned listener. NULL includes older rows
     * whose hand-out history we cannot prove.
     */
    lastClaim: text("last_claim"),
    /**
     * What its last hand-out sent beside the request's own headers, a
     * signature described and never its value (`SentHeaders`), written
     * with the claim. The attempt that claim comes to takes it, and it is
     * `NULL` again. `NULL` before any hand-out, and on deliveries from
     * before it was kept.
     */
    handedOutHeaders: text("handed_out_headers", {
      mode: "json",
    }).$type<unknown>(),
  },
  (table) => [
    index("deliveries_request_id").on(table.requestId),
    // Only pending rows are in it, so the sweep's query stays small however
    // many deliveries an environment has settled.
    index("deliveries_pending_due_at")
      .on(table.dueAt)
      .where(sql`status = 'pending'`),
    // The pending deliveries waiting for a machine, oldest first: what a
    // machine that asks for work is given. Only those are in it.
    index("deliveries_pending_listen_id")
      .on(table.id)
      .where(sql`status = 'pending' AND via = 'listen'`),
    // A list narrowed to one destination, newest first.
    index("deliveries_destination_id").on(table.destination, table.id),
    // Only failed deliveries are in these, newest first: the list and the
    // count narrowed to them, and the requests that have one. A delivery
    // delivered first time is never written to either. There is no index
    // of every delivery's state: an entry is written each time a statement
    // sets `status`, which every claim and attempt does, and that was a
    // third of a delivery's rows. Pending ones are read off the partial
    // indexes above, delivered ones (nearly every row) by primary key.
    index("deliveries_failed_id")
      .on(table.id)
      .where(sql`status = 'failed'`),
    index("deliveries_failed_request_id")
      .on(table.requestId)
      .where(sql`status = 'failed'`),
    // The failed deliveries by when they last failed, with whom to: the
    // overview counts those that failed in its window off this alone, the
    // window's and no others. Ordered by id, a delivery made long before
    // the window and failed in it is out of reach. Written, like the two
    // above, only when a delivery fails or leaves failed (a replay).
    index("deliveries_failed_completed_at")
      .on(table.completedAt, table.destination, table.source)
      .where(sql`status = 'failed'`),
    // Only cancelled deliveries, newest first: the list and the count
    // narrowed to them. Written only when a person cancels one.
    index("deliveries_cancelled_id")
      .on(table.id)
      .where(sql`status = 'cancelled'`),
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
    /** Where it was sent. `NULL` on attempts from before this was kept. */
    url: text("url"),
    /** Milliseconds since the Unix epoch. */
    startedAt: integer("started_at").notNull(),
    durationMillis: integer("duration_millis").notNull(),
    /**
     * What came of it, JSON-encoded with its Schema, without the
     * response's headers, which are kept apart so a list of attempts does
     * not read them.
     */
    outcome: text("outcome", { mode: "json" }).$type<unknown>().notNull(),
    /**
     * What its hand-out sent beside the request's own headers
     * (`SentHeaders`), taken from the delivery when it was recorded.
     * `NULL` when nothing was sent (a delivery no machine took), and on
     * attempts from before it was kept.
     */
    sentHeaders: text("sent_headers", { mode: "json" }).$type<unknown>(),
    /**
     * The response's headers, as far as they are kept
     * (`ResponseHeaders`). `NULL` when there was no response, when its
     * sender did not report them (a `dh listen` from before), and on
     * attempts from before they were kept.
     */
    responseHeaders: text("response_headers", {
      mode: "json",
    }).$type<unknown>(),
  },
  (table) => [index("attempts_delivery_id").on(table.deliveryId)],
);

/**
 * Each destination's latest attempt, whichever of its deliveries it was
 * of: what the destination last answered, which the overview says. Kept
 * in the same transaction as the attempt it names, and moved only by one
 * that started later, so it is one lookup however many deliveries the
 * destination has, and an older delivery tried again after a newer one is
 * what it says. A destination tried only before this table was made has
 * no row until its next attempt (`DeliveryRepository.lastAttemptTo` reads
 * its newest delivery's instead).
 */
export const destinationAttempts = sqliteTable("destination_attempts", {
  destination: text("destination").primaryKey(),
  /** The attempt, in `attempts`. */
  attemptId: text("attempt_id").notNull(),
  /** When it started. Milliseconds since the Unix epoch. */
  startedAt: integer("started_at").notNull(),
});

/**
 * Issues: each a destination's failures of one kind, grouped for as long as
 * they last (`Issue` in the delivery context). Written in the same
 * transaction as the attempt that opens, counts in or resolves one, and
 * by a person who acknowledges or resolves one.
 */
export const issues = sqliteTable(
  "issues",
  {
    /** `iss_<ULID>`: sorts by when it opened, so it is also the list order. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    /** The destination's name. */
    destination: text("destination").notNull(),
    /** An old subscriber's success must not resolve its replacement's issue. */
    endpointGeneration: integer("endpoint_generation"),
    /** A status (`503`), `timeout` or `unreachable`. */
    kind: text("kind").notNull(),
    /** `open`, `acknowledged` or `resolved`. */
    state: text("state").notNull(),
    /** Milliseconds since the Unix epoch. */
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    attemptsFailed: integer("attempts_failed").notNull(),
    deliveriesAffected: integer("deliveries_affected").notNull(),
    /** Its last failed attempt (`LastFailure`), JSON-encoded. */
    last: text("last", { mode: "json" }).$type<unknown>().notNull(),
    /** Who acknowledged it (`Acknowledgement`), JSON; `NULL` until then. */
    acknowledged: text("acknowledged", { mode: "json" }).$type<unknown>(),
    /** How it was resolved (`Resolution`), JSON; `NULL` until then. */
    resolved: text("resolved", { mode: "json" }).$type<unknown>(),
  },
  (table) => [
    // A destination's live issues, read with every attempt to it. Only
    // live ones are in it, so it stays as small as they are.
    index("issues_live_destination")
      .on(table.destination)
      .where(sql`state <> 'resolved'`),
    // The live issues, newest first: a list of them, and their count.
    index("issues_live_id")
      .on(table.id)
      .where(sql`state <> 'resolved'`),
    // A list narrowed to one state, newest first.
    index("issues_state_id").on(table.state, table.id),
  ],
);

/**
 * Which deliveries a live issue has counted, so each is counted once
 * however many of its attempts fail the issue's way. An issue's rows go
 * when it is resolved: it counts nothing more.
 */
export const issueDeliveries = sqliteTable(
  "issue_deliveries",
  {
    issueId: text("issue_id").notNull(),
    deliveryId: text("delivery_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.deliveryId] })],
);

/**
 * How many requests each source sent in each five-minute slot, and their
 * verdicts. A row is added to in the same transaction as the request it
 * counts.
 */
export const requestStats = sqliteTable(
  "request_stats",
  {
    /** The start of the slot. Milliseconds since the Unix epoch. */
    slot: integer("slot").notNull(),
    /** The source's name. Empty for requests whose path named none. */
    source: text("source").notNull(),
    /** Every request stored, whatever its verdict: held ones included. */
    received: integer("received").notNull().default(0),
    /**
     * Of those, the ones verified, and the ones that failed verification,
     * held or delivered under `report`. A request not checked is in
     * neither: it is `received` less both. Counted from the migration
     * that added them; slots from before have none.
     */
    verified: integer("verified").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Of the failed, the ones held: given no delivery. */
    held: integer("held").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.slot, table.source] })],
);

/** A count of attempts in one duration bucket of `Stats.durationEdges`. */
const bucket = (name: string) => integer(name).notNull().default(0);

/**
 * How many deliveries settled in each five-minute slot, by source and
 * destination, how many attempts left theirs to be retried, and how long
 * every attempt took. A row is added to in the same transaction as the
 * attempt it counts.
 */
export const deliveryStats = sqliteTable(
  "delivery_stats",
  {
    /** The start of the slot. Milliseconds since the Unix epoch. */
    slot: integer("slot").notNull(),
    /** The source's name. Empty when the delivery has none. */
    source: text("source").notNull(),
    destination: text("destination").notNull(),
    delivered: integer("delivered").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** Attempts that failed and left their delivery pending for a retry. */
    retried: integer("retried").notNull().default(0),
    // One column per duration bucket, so a slot is added to with one
    // statement and a window is summed by the database.
    d00: bucket("d00"),
    d01: bucket("d01"),
    d02: bucket("d02"),
    d03: bucket("d03"),
    d04: bucket("d04"),
    d05: bucket("d05"),
    d06: bucket("d06"),
    d07: bucket("d07"),
    d08: bucket("d08"),
    d09: bucket("d09"),
    d10: bucket("d10"),
    d11: bucket("d11"),
    d12: bucket("d12"),
    d13: bucket("d13"),
    d14: bucket("d14"),
    d15: bucket("d15"),
  },
  (table) => [
    primaryKey({ columns: [table.slot, table.source, table.destination] }),
  ],
);

/** A meter's total for the hour: see `@durablehooks/usage/domain/Meter`. */
const meter = (name: string) => integer(name).notNull().default(0);

/**
 * The environment's usage, one row per hour, a column per meter: what it
 * reports to the ledger. A row is added to in the same transaction as what
 * it counts, beside the chart's counts above. Unlike them it has no source
 * or destination, and is never pruned: it is small, and it is money.
 *
 * The column names are the meters' names, so a row reads as a report's
 * totals with no table between them.
 */
export const usageHours = sqliteTable(
  "usage_hours",
  {
    /** The start of the hour, in UTC. Milliseconds since the Unix epoch. */
    hour: integer("hour").primaryKey(),
    requests: meter("requests"),
    requestBytes: meter("request_bytes"),
    /**
     * Deliveries created for requests that are not test events. Counted
     * from the migration that added it, with no backfill.
     */
    deliveries: meter("deliveries"),
    /**
     * Billable deliveries (docs/billing.md, "The unit"): a webhook's
     * deliveries, or one if it has none, times its body's 64 KiB chunks.
     * Counted in the same upsert as `deliveries`, from the migration that
     * added it, with no backfill.
     */
    billable: meter("billable"),
    verifiedReceipts: meter("verified_receipts"),
    verifiedDispatches: meter("verified_dispatches"),
    verifiedRecoveries: meter("verified_recoveries"),
    attempts: meter("attempts"),
    relayAttempts: meter("relay_attempts"),
    delivered: meter("delivered"),
    failed: meter("failed"),
    /**
     * Webhooks stored and held by verification: counted here and not in
     * `requests` or `request_bytes`, so billing can leave them out.
     */
    requestsRejected: meter("requests_rejected"),
    /** Goes up by one with every count added to the row. */
    version: integer("version").notNull(),
    /** The newest version put in a report. Zero until one is. */
    sentVersion: integer("sent_version").notNull().default(0),
    /** The newest version the ledger confirmed it holds. Zero until one is. */
    settledVersion: integer("settled_version").notNull().default(0),
    /**
     * When a report last carried the hour. Milliseconds since the Unix
     * epoch; null until one has. Each hour's wait to be sent again runs
     * from its own, so hours sent meanwhile never put it off.
     */
    sentAt: integer("sent_at"),
  },
  (table) => [
    // Only hours the ledger has not confirmed are in it, so reporting
    // reads a few rows however many hours an environment has lived. The
    // unsent and the waiting hours are among them, and are read off it
    // too: an index whose condition names `version` is written again by
    // every count, so each one more is a row more per webhook.
    index("usage_hours_unsettled")
      .on(table.hour)
      .where(sql`version > settled_version`),
  ],
);

/** Where reporting stands as a whole: one row, once a report has been sent. */
export const usageFlush = sqliteTable("usage_flush", {
  /** Always 1. */
  id: integer("id").primaryKey(),
  /**
   * When a report was last sent. No longer read or written: each hour
   * keeps its own (`usage_hours.sent_at`). Kept, as migrations only add.
   */
  lastSentAt: integer("last_sent_at"),
  /** Reports sent since nothing was last left unsettled. */
  unconfirmedSends: integer("unconfirmed_sends").notNull().default(0),
});

/**
 * The environment's secrets: a provider's, set for a source, and ours,
 * made for a destination (`@durablehooks/signatures`). Each is encrypted
 * by the `Cipher`, bound to this environment, its kind, its name and its
 * version, so a row copied anywhere else does not decrypt. A secret rolled
 * keeps its old version beside the new one until `accepted_until`.
 */
export const secrets = sqliteTable(
  "secrets",
  {
    /** `source` or `destination`. */
    kind: text("kind").notNull(),
    /** The source's or the destination's name in routing. */
    name: text("name").notNull(),
    /** Counts up from 1 for each secret set under this kind and name. */
    version: integer("version").notNull(),
    /** The secret encrypted, with its authentication tag. */
    ciphertext: bytes("ciphertext").notNull(),
    /** The nonce it was encrypted with, never used for another. */
    nonce: bytes("nonce").notNull(),
    /** Which version of the key encrypted it, so the key can be rotated. */
    keyVersion: integer("key_version").notNull(),
    /** What is shown in its place: its last four characters. */
    lastFour: text("last_four").notNull(),
    /** Milliseconds since the Unix epoch. */
    setAt: integer("set_at").notNull(),
    /** Who set it: a label the caller gave. */
    setBy: text("set_by").notNull(),
    /**
     * When it stops being accepted, in milliseconds since the Unix epoch.
     * `NULL` for the current secret of its kind and name.
     */
    acceptedUntil: integer("accepted_until"),
  },
  // Every read is of one kind and name, which this is the key of.
  (table) => [primaryKey({ columns: [table.kind, table.name, table.version] })],
);

/**
 * Who the environment's alerts go to (`@durablehooks/alerts`): one row,
 * there once anything was chosen. The webhook's address is a secret: it
 * is encrypted by the alerts context's `Cipher`, bound to this
 * environment, under the same keys as `secrets`, and only its host and
 * last four are kept in the clear, to show in its place. Its columns are
 * all `NULL` while no webhook is set.
 */
export const alertSettings = sqliteTable("alert_settings", {
  /** Always 1. */
  id: integer("id").primaryKey(),
  /** 1 when the workspace's members are mailed. */
  mail: integer("mail").notNull().default(0),
  /** The address encrypted, with its authentication tag. */
  webhookCiphertext: bytes("webhook_ciphertext"),
  /** The nonce it was encrypted with. */
  webhookNonce: bytes("webhook_nonce"),
  /** Which version of the secrets key encrypted it. */
  webhookKeyVersion: integer("webhook_key_version"),
  /** Shown in its place: the host it posts to. */
  webhookHost: text("webhook_host"),
  /** Shown in its place: its last four characters. */
  webhookLastFour: text("webhook_last_four"),
  /** Milliseconds since the Unix epoch. */
  webhookSetAt: integer("webhook_set_at"),
  /** Who set it: a label the caller gave. */
  webhookSetBy: text("webhook_set_by"),
});

/**
 * When each destination's last "opened" alert was sent: the rate rule
 * holds another within 15 minutes of it. One row per destination ever
 * alerted on.
 */
export const alertDestinations = sqliteTable("alert_destinations", {
  destination: text("destination").primaryKey(),
  /** Milliseconds since the Unix epoch. */
  openedAlertAt: integer("opened_alert_at").notNull(),
});

/**
 * Each live issue alerts heard open while someone was to be told: `told`,
 * so its resolving is told too, or `held` by the rate rule until
 * `held_until`. A row goes when its issue is resolved, or is told after
 * all, or is found resolved when it would have been.
 */
export const alertIssues = sqliteTable("alert_issues", {
  /** The issue's identifier, in `issues`. */
  issueId: text("issue_id").primaryKey(),
  destination: text("destination").notNull(),
  /** `told` or `held`. */
  standing: text("standing").notNull(),
  /** Milliseconds since the Unix epoch; `NULL` once told. */
  heldUntil: integer("held_until"),
  /** The issue as it opened (`AlertIssue`), JSON-encoded. */
  issue: text("issue", { mode: "json" }).$type<unknown>().notNull(),
});

export const relations = defineRelations({
  requests,
  changeLog,
  routing,
  pause,
  limits,
  deliveries,
  attempts,
  issues,
  issueDeliveries,
  requestStats,
  deliveryStats,
  usageHours,
  usageFlush,
  secrets,
  alertSettings,
  alertDestinations,
  alertIssues,
});
