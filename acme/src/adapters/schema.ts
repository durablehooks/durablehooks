/**
 * The ledger's tables in D1: events, the attempts that arrived for them,
 * and when Acme last sent and checked.
 *
 * Change this file, then run `bun run generate` in `acme/` and commit the
 * new migration with it. Migrations are applied when the stack is
 * deployed, and only ever add. The triggers are not here, as Drizzle does
 * not model them: they are a migration of hand-written SQL
 * (`drizzle-kit generate --custom`), `migrations/*_ledger_triggers`.
 *
 * What Acme has told Slack is kept here too (`application/Told.ts`): when
 * a wrong event was told, how each part of the service and each scenario
 * stands, what a tick decided to tell and has not yet, and which tick may
 * tell now.
 *
 * Times are milliseconds since the epoch. What the check needs whole (the
 * plan, the API's last answer, the steps) is JSON text in one column each:
 * it is only ever read with its event. Every query the ledger makes is by
 * an index below; the comment on each says which.
 */
import { defineRelations, sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const events = sqliteTable(
  "events",
  {
    /** The minute it was sent in, its scenario and a suffix: `EventIds.ts`. */
    id: text("id").primaryKey(),
    scenario: text("scenario").notNull(),
    sentAt: integer("sent_at").notNull(),
    deadline: integer("deadline").notNull(),
    /** `Plan`, as JSON: what it was promised when it was sent. */
    plan: text("plan").notNull(),
    /** Ingest's status, `0` for no answer; `NULL` until the send ends. */
    ingestStatus: integer("ingest_status"),
    ingestError: text("ingest_error"),
    /**
     * Whether ingest's answer was `read` (and was what Acme expects),
     * `malformed` (it arrived, and was not), or `unreadable` (it never
     * arrived whole); `NULL` until the send ends, or when nothing answered.
     */
    ingestAnswer: text("ingest_answer"),
    requestId: text("request_id"),
    /** The deliveries ingest said it made, as a JSON array. */
    deliveryIds: text("delivery_ids"),
    replayedAt: integer("replayed_at"),
    /**
     * When a check claimed the replay, just before asking for it: a replay
     * is asked for only by the check whose write claimed it.
     */
    replayClaimedAt: integer("replay_claimed_at"),
    replayError: text("replay_error"),
    /** `Said`, as JSON: the API's account when last read. */
    said: text("said"),
    /** `open`, `right` or `wrong`. */
    verdict: text("verdict").notNull(),
    finding: text("finding"),
    /** The steps of the last check, as JSON. */
    steps: text("steps"),
    checkedAt: integer("checked_at"),
    /** While open, when it is next due a check. */
    nextCheckAt: integer("next_check_at").notNull(),
    /**
     * Counted up by every write a check reads: an arrival (by the triggers
     * in `migrations/*_ledger_triggers`), ingest's answer, a send claimed
     * again, a replay claimed or its outcome kept, a check saved. A check is
     * saved only over the revision it read (`Ledger.save`).
     */
    revision: integer("revision").notNull().default(0),
    firstAttemptMillis: integer("first_attempt_millis"),
    repeats: integer("repeats").notNull().default(0),
    /**
     * When a wrong verdict was told to Slack: counted in its scenario's
     * trouble, by the telling that decided it (`Told.markTold`). Not a
     * change a check reads, so it
     * counts no revision. Events wrong before it was added were marked
     * told by its migration, so they are never told.
     */
    wrongToldAt: integer("wrong_told_at"),
  },
  (table) => [
    // The checker: open events due a check.
    index("events_due").on(table.verdict, table.nextCheckAt),
    // The report: a window of sending, read from the index alone.
    index("events_window").on(
      table.sentAt,
      table.scenario,
      table.verdict,
      table.repeats,
      table.firstAttemptMillis,
    ),
    // The list, narrowed by scenario.
    index("events_scenario").on(table.scenario, table.id),
    // The list narrowed by verdict, and pruning.
    index("events_verdict").on(table.verdict, table.id),
    // Telling: the wrong events not yet told, and only those.
    index("events_untold")
      .on(table.id)
      .where(sql`verdict = 'wrong' and wrong_told_at is null`),
  ],
);

export const arrivals = sqliteTable(
  "arrivals",
  {
    eventId: text("event_id").notNull(),
    receiver: text("receiver").notNull(),
    /** `''` when the attempt came without one. */
    deliveryId: text("delivery_id").notNull(),
    /** `0` when the attempt came without a number. */
    attempt: integer("attempt").notNull(),
    requestId: text("request_id"),
    arrivedAt: integer("arrived_at").notNull(),
    bodyHash: text("body_hash").notNull(),
    signatureOk: integer("signature_ok", { mode: "boolean" }).notNull(),
    /** The sender's headers that did not arrive, by name, as a JSON array. */
    missingHeaders: text("missing_headers").notNull(),
    hopArrived: integer("hop_arrived", { mode: "boolean" }).notNull(),
    answeredStatus: integer("answered_status").notNull(),
    answeredDelaySeconds: integer("answered_delay_seconds").notNull(),
    repeats: integer("repeats").notNull().default(0),
    /**
     * `ArrivedSignatures`, as JSON, for an event whose source the service
     * verifies; `NULL` for any other.
     */
    signatures: text("signatures"),
  },
  // One row per attempt of a delivery: a repeat counts up `repeats`. The
  // event's arrivals are read by its prefix.
  (table) => [
    primaryKey({
      columns: [table.eventId, table.receiver, table.deliveryId, table.attempt],
    }),
  ],
);

/**
 * When Acme last sent (`sent`) and last checked (`checked`); and, as
 * `note:<scenario>`, why a scenario is not being sent now, said when it
 * was last decided (`note`, `NULL` once it is sent again).
 */
export const heartbeat = sqliteTable("heartbeat", {
  name: text("name").primaryKey(),
  at: integer("at").notNull(),
  note: text("note"),
});

/**
 * How each part of the service stands as Acme reaches it
 * (`domain/Reach.ts`): `ingest` and `api`.
 */
export const reach = sqliteTable("reach", {
  part: text("part").primaryKey(),
  down: integer("down", { mode: "boolean" }).notNull(),
  failing: integer("failing").notNull(),
  since: integer("since"),
  detail: text("detail"),
  /** Counted up by every write. */
  revision: integer("revision").notNull(),
});

/**
 * What each tick heard of each part of the service (`domain/Reach.ts`),
 * kept by every tick, whether or not it takes the lease to tell, until the
 * tick holding it folds the row into `reach`. Only added to, and deleted
 * once folded: a tick that could not tell still counts.
 */
export const observations = sqliteTable("observations", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  /** The tick that heard it. */
  at: integer("at").notNull(),
  part: text("part").notNull(),
  /** Whether a call to the part was answered below 500. */
  up: integer("up", { mode: "boolean" }).notNull(),
  /** The failures, briefly, when none was. */
  detail: text("detail"),
});

/** How each scenario stands, as told (`domain/Troubles.ts`). */
export const troubles = sqliteTable("troubles", {
  scenario: text("scenario").primaryKey(),
  wrong: integer("wrong", { mode: "boolean" }).notNull(),
  since: integer("since"),
  lastWrongAt: integer("last_wrong_at"),
  wrongs: integer("wrongs").notNull(),
  /** The findings said in this trouble, as a JSON array. */
  findings: text("findings").notNull(),
  /** Counted up by every write. */
  revision: integer("revision").notNull(),
});

/**
 * Who may tell Slack now (`Told.takeLease`): one row, `telling`, taken by
 * one tick at a time until `until`, or until the tick gives it back.
 */
export const leases = sqliteTable("leases", {
  name: text("name").primaryKey(),
  /** The tick that holds it: a name of its own. */
  holder: text("holder").notNull(),
  until: integer("until").notNull(),
});

/**
 * What a tick decided to tell, kept before any of it is posted
 * (`application/Telling.ts`): the posts, in order, and the changes to the
 * states above that go with them. A row goes once its changes are made and
 * each of its posts is settled.
 */
export const tellings = sqliteTable("tellings", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  /** The tick that decided it. */
  at: integer("at").notNull(),
  /** The posts' texts, as a JSON array, posted in this order. */
  posts: text("posts").notNull(),
  /** How many of them are settled: posted, or refused for good. */
  settled: integer("settled").notNull().default(0),
  /** The changes, as JSON: events told, parts' and scenarios' states. */
  changes: text("changes").notNull(),
  /** Whether the changes have been made. */
  applied: integer("applied", { mode: "boolean" }).notNull().default(false),
});

export const relations = defineRelations({
  events,
  arrivals,
  heartbeat,
  reach,
  observations,
  troubles,
  leases,
  tellings,
});
