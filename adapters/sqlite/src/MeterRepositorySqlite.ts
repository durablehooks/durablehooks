/**
 * `MeterRepository` on the environment database: the hours `MeterRows`
 * counts into, read for reporting, and marked sent and settled.
 *
 * A row's meter columns are named as the meters are, so a row becomes a
 * report's totals by name. Rows are decoded with Schema on the way out, so
 * a row that does not have the shape the table promises fails as a
 * `PersistenceError` here.
 */
import { MeterRepository } from "@durablehooks/usage/application/MeterRepository";
import { FlushState } from "@durablehooks/usage/domain/FlushState";
import { MeterCount } from "@durablehooks/usage/domain/Meter";
import { MeterHour } from "@durablehooks/usage/domain/MeterHour";
import type { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import { Version } from "@durablehooks/usage/domain/UsageReport";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { usageFlush, usageHours } from "./schema.ts";

const HourRow = Schema.Struct({
  hour: Schema.DateTimeUtcFromMillis,
  verifiedReceipts: MeterCount,
  verifiedDispatches: MeterCount,
  verifiedRecoveries: MeterCount,
  requests: MeterCount,
  requestBytes: MeterCount,
  deliveries: MeterCount,
  billable: MeterCount,
  attempts: MeterCount,
  relayAttempts: MeterCount,
  delivered: MeterCount,
  failed: MeterCount,
  requestsRejected: MeterCount,
  version: Version,
  sentVersion: Schema.Int,
  settledVersion: Schema.Int,
  sentAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});

const FlushRow = Schema.Struct({
  unconfirmedSends: Schema.Int,
});

const SentAtRow = Schema.Struct({
  sentAt: Schema.DateTimeUtcFromMillis,
});

const decodeHourRows = Schema.decodeUnknownEffect(Schema.Array(HourRow));
const decodeFlushRows = Schema.decodeUnknownEffect(Schema.Array(FlushRow));
const decodeSentAtRows = Schema.decodeUnknownEffect(Schema.Array(SentAtRow));

/** An hour from its decoded row, its meters by their names. */
const toMeterHour = (row: typeof HourRow.Type): MeterHour =>
  new MeterHour({
    hour: row.hour,
    version: row.version,
    sentVersion: row.sentVersion,
    settledVersion: row.settledVersion,
    sentAt: row.sentAt,
    meters: {
      ...(row.verifiedReceipts
        ? { verified_receipts: row.verifiedReceipts }
        : {}),
      ...(row.verifiedDispatches
        ? { verified_dispatches: row.verifiedDispatches }
        : {}),
      ...(row.verifiedRecoveries
        ? { verified_recoveries: row.verifiedRecoveries }
        : {}),
      requests: row.requests,
      request_bytes: row.requestBytes,
      deliveries: row.deliveries,
      billable: row.billable,
      attempts: row.attempts,
      relay_attempts: row.relayAttempts,
      delivered: row.delivered,
      failed: row.failed,
      requests_rejected: row.requestsRejected,
    },
  });

/**
 * The query behind `unsettled`, exported so a test can read its plan.
 *
 * Only unsettled hours are in `usage_hours_unsettled`, so this reads a few
 * rows however many hours an environment has lived. As with the sweep's
 * queries (`DeliveryRepositorySqlite.dueQuery`), the index's condition is
 * written into the SQL, which SQLite must see to use a partial index, and
 * the index is named with `INDEXED BY`, so the planner, which has no
 * statistics in an environment's database, uses it or refuses the
 * statement and never quietly walks the table.
 */
export const unsettledQuery = (
  db: Database["Service"],
  query: { readonly limit: number; readonly after: DateTime.Utc | undefined },
) => {
  const after =
    query.after === undefined
      ? sql``
      : sql` AND hour > ${DateTime.toEpochMillis(query.after)}`;
  return db
    .select()
    .from(usageHours)
    .where(
      inArray(
        usageHours.hour,
        sql`(
          SELECT hour FROM usage_hours INDEXED BY usage_hours_unsettled
          WHERE version > settled_version${after}
          ORDER BY hour
          LIMIT ${query.limit}
        )`,
      ),
    )
    .orderBy(asc(usageHours.hour));
};

/**
 * The query behind `unsent`, exported so a test can read its plan: the
 * hours counted since they were last sent, read off
 * `usage_hours_unsettled`, named for the reason `unsettledQuery` gives. An
 * hour counted since it was sent is unsettled too, unless the ledger
 * already holds that version, and then there is nothing to send.
 */
export const unsentQuery = (db: Database["Service"], limit: number) =>
  db
    .select()
    .from(usageHours)
    .where(
      inArray(
        usageHours.hour,
        sql`(
          SELECT hour FROM usage_hours INDEXED BY usage_hours_unsettled
          WHERE version > settled_version AND version > sent_version
          ORDER BY hour
          LIMIT ${limit}
        )`,
      ),
    )
    .orderBy(asc(usageHours.hour));

/**
 * The query behind `due`, exported so a test can read its plan: the hours
 * counted since they were sent, and the hours waiting for the ledger that
 * were sent no later than the cutoff, oldest first. Both are unsettled, so
 * it reads `usage_hours_unsettled` alone and never walks the hours the
 * ledger already holds; the index is named for the reason
 * `unsettledQuery` gives. `FlushSchedule.needsSending` is the same rule,
 * and the tests hold the two to each other.
 */
export const dueQuery = (
  db: Database["Service"],
  query: { readonly limit: number; readonly sentNoLaterThan: DateTime.Utc },
) =>
  db
    .select()
    .from(usageHours)
    .where(
      inArray(
        usageHours.hour,
        sql`(
          SELECT hour FROM usage_hours INDEXED BY usage_hours_unsettled
          WHERE version > settled_version
            AND (version > sent_version
              OR sent_at <= ${DateTime.toEpochMillis(query.sentNoLaterThan)})
          ORDER BY hour
          LIMIT ${query.limit}
        )`,
      ),
    )
    .orderBy(asc(usageHours.hour));

/**
 * The query behind `oldestWaiting`, exported so a test can read its plan:
 * of the unsettled hours, which are few, the one sent longest ago and not
 * counted since.
 */
export const oldestWaitingQuery = sql`
  SELECT sent_at AS sentAt FROM usage_hours INDEXED BY usage_hours_unsettled
  WHERE version > settled_version AND version <= sent_version
    AND sent_at IS NOT NULL
  ORDER BY sent_at
  LIMIT 1
`;

/**
 * Whether no hour is left unsettled, for the statement `settle` ends with,
 * read off the same index.
 */
const nothingUnsettled = sql`NOT EXISTS (
  SELECT 1 FROM usage_hours INDEXED BY usage_hours_unsettled
  WHERE version > settled_version
)`;

export const layer = Layer.effect(
  MeterRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const unsettled = Effect.fn("MeterRepository.unsettled")(function* (query: {
      readonly limit: number;
      readonly after: DateTime.Utc | undefined;
    }) {
      const rows = yield* unsettledQuery(db, query);
      return (yield* decodeHourRows(rows)).map(toMeterHour);
    }, failAs("MeterRepository.unsettled"));

    const unsent = Effect.fn("MeterRepository.unsent")(function* (
      limit: number,
    ) {
      const rows = yield* unsentQuery(db, limit);
      return (yield* decodeHourRows(rows)).map(toMeterHour);
    }, failAs("MeterRepository.unsent"));

    const due = Effect.fn("MeterRepository.due")(function* (query: {
      readonly limit: number;
      readonly sentNoLaterThan: DateTime.Utc;
    }) {
      const rows = yield* dueQuery(db, query);
      return (yield* decodeHourRows(rows)).map(toMeterHour);
    }, failAs("MeterRepository.due"));

    const oldestWaiting = Effect.gen(function* () {
      const rows = yield* db.all(oldestWaitingQuery);
      const [row] = yield* decodeSentAtRows(rows);
      return row === undefined ? null : row.sentAt;
    }).pipe(
      failAs("MeterRepository.oldestWaiting"),
      Effect.withSpan("MeterRepository.oldestWaiting"),
    );

    const recordSent = Effect.fn("MeterRepository.recordSent")(function* (
      hours: ReadonlyArray<SettledHour>,
      at: DateTime.Utc,
    ) {
      const sentAt = DateTime.toEpochMillis(at);
      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          for (const { hour, version } of hours) {
            yield* tx
              .update(usageHours)
              .set({
                sentVersion: sql`max(${usageHours.sentVersion}, ${version})`,
                sentAt,
              })
              .where(eq(usageHours.hour, DateTime.toEpochMillis(hour)));
          }
          yield* tx
            .insert(usageFlush)
            .values({ id: 1, unconfirmedSends: 1 })
            .onConflictDoUpdate({
              target: usageFlush.id,
              set: {
                unconfirmedSends: sql`${usageFlush.unconfirmedSends} + 1`,
              },
            });
        }),
      );
    }, failAs("MeterRepository.recordSent"));

    const settle = Effect.fn("MeterRepository.settle")(function* (
      hours: ReadonlyArray<SettledHour>,
    ) {
      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          for (const { hour, version } of hours) {
            // Never past the row's own version: a confirmation of a
            // version it never had would otherwise pass for counts not
            // yet made.
            yield* tx
              .update(usageHours)
              .set({
                settledVersion: sql`max(${usageHours.settledVersion}, min(${version}, ${usageHours.version}))`,
              })
              .where(eq(usageHours.hour, DateTime.toEpochMillis(hour)));
          }
          yield* tx
            .update(usageFlush)
            .set({ unconfirmedSends: 0 })
            .where(nothingUnsettled);
        }),
      );
    }, failAs("MeterRepository.settle"));

    // By the primary key, newest first: never more than `limit` rows.
    const recent = Effect.fn("MeterRepository.recent")(function* (
      limit: number,
    ) {
      const rows = yield* db
        .select()
        .from(usageHours)
        .orderBy(desc(usageHours.hour))
        .limit(limit);
      return (yield* decodeHourRows(rows)).map(toMeterHour);
    }, failAs("MeterRepository.recent"));

    const flushState = Effect.gen(function* () {
      const rows = yield* db
        .select({
          unconfirmedSends: usageFlush.unconfirmedSends,
        })
        .from(usageFlush)
        .where(eq(usageFlush.id, 1))
        .limit(1);
      const [row] = yield* decodeFlushRows(rows);
      return row === undefined ? FlushState.initial : new FlushState(row);
    }).pipe(
      failAs("MeterRepository.flushState"),
      Effect.withSpan("MeterRepository.flushState"),
    );

    return MeterRepository.of({
      unsettled,
      unsent,
      due,
      oldestWaiting,
      recordSent,
      settle,
      recent,
      flushState,
    });
  }),
);
