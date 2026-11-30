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
  requests: MeterCount,
  requestBytes: MeterCount,
  attempts: MeterCount,
  relayAttempts: MeterCount,
  delivered: MeterCount,
  failed: MeterCount,
  version: Version,
  sentVersion: Schema.Int,
  settledVersion: Schema.Int,
});

const FlushRow = Schema.Struct({
  lastSentAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  unconfirmedSends: Schema.Int,
});

const decodeHourRows = Schema.decodeUnknownEffect(Schema.Array(HourRow));
const decodeFlushRows = Schema.decodeUnknownEffect(Schema.Array(FlushRow));

/** An hour from its decoded row, its meters by their names. */
const toMeterHour = (row: typeof HourRow.Type): MeterHour =>
  new MeterHour({
    hour: row.hour,
    version: row.version,
    sentVersion: row.sentVersion,
    settledVersion: row.settledVersion,
    meters: {
      requests: row.requests,
      request_bytes: row.requestBytes,
      attempts: row.attempts,
      relay_attempts: row.relayAttempts,
      delivered: row.delivered,
      failed: row.failed,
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
 * first entries of `usage_hours_unsent`, named for the reason
 * `unsettledQuery` gives.
 */
export const unsentQuery = (db: Database["Service"], limit: number) =>
  db
    .select()
    .from(usageHours)
    .where(
      inArray(
        usageHours.hour,
        sql`(
          SELECT hour FROM usage_hours INDEXED BY usage_hours_unsent
          WHERE version > sent_version
          ORDER BY hour
          LIMIT ${limit}
        )`,
      ),
    )
    .orderBy(asc(usageHours.hour));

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
              })
              .where(eq(usageHours.hour, DateTime.toEpochMillis(hour)));
          }
          yield* tx
            .insert(usageFlush)
            .values({ id: 1, lastSentAt: sentAt, unconfirmedSends: 1 })
            .onConflictDoUpdate({
              target: usageFlush.id,
              set: {
                lastSentAt: sentAt,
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
          lastSentAt: usageFlush.lastSentAt,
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
      recordSent,
      settle,
      recent,
      flushState,
    });
  }),
);
