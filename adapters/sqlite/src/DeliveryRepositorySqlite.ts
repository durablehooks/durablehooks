/** `DeliveryRepository` on the environment database. */
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import {
  Attempt,
  AttemptOutcome,
  OutcomeKind,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import {
  Delivery,
  DeliveryStatus,
  DeliveryVia,
  TimeoutSeconds,
} from "@durablehooks/delivery/domain/Delivery";
import {
  DeliveryEvent,
  subjectId,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  lt,
  lte,
  min,
  sql,
} from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import {
  attempts,
  changeLog,
  deliveries,
  deliveryStats,
  requests,
} from "./schema.ts";
import * as StatsRows from "./StatsRows.ts";

const OutcomeJson = Schema.toCodecJson(AttemptOutcome);

const DeliveryRow = Schema.Struct({
  id: DeliveryId,
  environmentId: EnvironmentId,
  requestId: RequestId,
  source: Schema.NullOr(Schema.String),
  destination: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  timeoutSeconds: TimeoutSeconds,
  via: DeliveryVia,
  status: DeliveryStatus,
  createdAt: Schema.DateTimeUtcFromMillis,
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  readyAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  attemptCount: Schema.Int,
  retries: Schema.Int,
  lastOutcome: Schema.NullOr(OutcomeKind),
  lastDurationMillis: Schema.NullOr(Schema.Int),
  responseStatus: Schema.NullOr(Schema.Int),
  dueAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  claimedUntil: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});

const AttemptRow = Schema.Struct({
  id: AttemptId,
  deliveryId: DeliveryId,
  number: Schema.Int,
  url: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtcFromMillis,
  durationMillis: Schema.Int,
  outcome: OutcomeJson,
});

const decodeDeliveryRows = Schema.decodeUnknownEffect(
  Schema.Array(DeliveryRow),
);
const decodeAttemptRows = Schema.decodeUnknownEffect(Schema.Array(AttemptRow));
const encodeOutcome = Schema.encodeEffect(OutcomeJson);
const decodeMillis = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.DateTimeUtcFromMillis),
);
const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      requestId: RequestId,
      status: DeliveryStatus,
      count: Schema.Int,
    }),
  ),
);
const decodeCount = Schema.decodeUnknownEffect(Schema.Int);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(DeliveryEvent));

const millisOrNull = (time: DateTime.Utc | null): number | null =>
  time === null ? null : DateTime.toEpochMillis(time);

/**
 * A delivery from its decoded row. One stored before retries has no
 * `ready_at`: it was ready when it was created.
 */
const toDelivery = (row: typeof DeliveryRow.Type): Delivery =>
  new Delivery({ ...row, readyAt: row.readyAt ?? row.createdAt });

/** A delivery as a row of `deliveries`. */
export const deliveryRow = (
  delivery: Delivery,
): typeof deliveries.$inferInsert => ({
  id: delivery.id,
  environmentId: delivery.environmentId,
  requestId: delivery.requestId,
  source: delivery.source,
  destination: delivery.destination,
  url: delivery.url,
  timeoutSeconds: delivery.timeoutSeconds,
  via: delivery.via,
  status: delivery.status,
  createdAt: DateTime.toEpochMillis(delivery.createdAt),
  completedAt: millisOrNull(delivery.completedAt),
  readyAt: DateTime.toEpochMillis(delivery.readyAt),
  attemptCount: delivery.attemptCount,
  retries: delivery.retries,
  lastOutcome: delivery.lastOutcome,
  lastDurationMillis: delivery.lastDurationMillis,
  responseStatus: delivery.responseStatus,
  dueAt: millisOrNull(delivery.dueAt),
  claimedUntil: millisOrNull(delivery.claimedUntil),
});

/**
 * The columns of a delivery that may change after it is created. `url` and
 * `timeoutSeconds` are among them: a delivery is handed out to go where its
 * destination points then, and keeps it. Each attempt records the URL it
 * went to.
 */
const changes = (delivery: Delivery) => {
  const row = deliveryRow(delivery);
  return {
    url: row.url,
    timeoutSeconds: row.timeoutSeconds,
    status: row.status,
    completedAt: row.completedAt,
    readyAt: row.readyAt,
    attemptCount: row.attemptCount,
    retries: row.retries,
    lastOutcome: row.lastOutcome,
    lastDurationMillis: row.lastDurationMillis,
    responseStatus: row.responseStatus,
    dueAt: row.dueAt,
    claimedUntil: row.claimedUntil,
  };
};

/**
 * The query behind `oldestForMachine`, exported so a test can read its plan.
 *
 * The pending deliveries for a machine are few, so the partial index of them
 * (`deliveries_pending_listen_id`) is what this must read, walking it in
 * `id` order and stepping over the few a machine holds. Without statistics,
 * which nothing ever gathers in an environment's database, SQLite's planner
 * prefers `deliveries_status_id` instead, and walks every pending delivery.
 * So the index is named with `INDEXED BY`: SQLite then uses it or refuses
 * the statement, and never quietly reads another. The condition is written
 * into the SQL, because SQLite uses a partial index only when it can see
 * that the query implies the index's own.
 */
export const oldestForMachineQuery = (
  db: Database["Service"],
  now: DateTime.Utc,
) =>
  db
    .select()
    .from(deliveries)
    .where(
      eq(
        deliveries.id,
        sql`(
          SELECT id FROM deliveries INDEXED BY deliveries_pending_listen_id
          WHERE status = 'pending' AND via = 'listen'
            AND (claimed_until IS NULL OR claimed_until <= ${DateTime.toEpochMillis(now)})
          ORDER BY id
          LIMIT 1
        )`,
      ),
    )
    .limit(1);

/**
 * The query behind `count`, exported so a test can read its plan.
 *
 * It counts the rows of a subquery that stops at `limit`, so it reads no
 * more than that many matches however many there are: `count(*)` over the
 * state itself would read every one. The subquery walks
 * `deliveries_status_id` from the newest down, named with `INDEXED BY` so
 * the planner, which has no statistics in an environment's database, never
 * walks the whole table for a destination instead. The state is written
 * into the SQL, not bound, as `pending` is everywhere else: one of three
 * known words, picked here, never the caller's text.
 */
export const countQuery = (query: {
  readonly limit: number;
  readonly notBefore: DeliveryId | undefined;
  readonly status: DeliveryStatus;
  readonly destination: string | undefined;
}) => {
  const status = {
    pending: sql`status = 'pending'`,
    delivered: sql`status = 'delivered'`,
    failed: sql`status = 'failed'`,
  }[query.status];
  const notBefore =
    query.notBefore === undefined ? sql`` : sql` AND id >= ${query.notBefore}`;
  const destination =
    query.destination === undefined
      ? sql``
      : sql` AND destination = ${query.destination}`;
  return sql<{ count: number }>`
    SELECT count(*) AS count FROM (
      SELECT 1 FROM deliveries INDEXED BY deliveries_status_id
      WHERE ${status}${notBefore}${destination}
      ORDER BY id DESC
      LIMIT ${query.limit}
    )
  `;
};

export const layer = Layer.effect(
  DeliveryRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const findById = Effect.fn("DeliveryRepository.findById")(function* (
      id: DeliveryId,
    ) {
      const rows = yield* db
        .select()
        .from(deliveries)
        .where(eq(deliveries.id, id))
        .limit(1);
      const [row] = yield* decodeDeliveryRows(rows);
      return row === undefined
        ? Option.none<Delivery>()
        : Option.some(toDelivery(row));
    }, failAs("DeliveryRepository.findById"));

    const attemptsOf = Effect.fn("DeliveryRepository.attemptsOf")(function* (
      id: DeliveryId,
    ) {
      const rows = yield* db
        .select()
        .from(attempts)
        .where(eq(attempts.deliveryId, id))
        .orderBy(asc(attempts.number));
      const decoded = yield* decodeAttemptRows(rows);
      return decoded.map((row) => new Attempt(row));
    }, failAs("DeliveryRepository.attemptsOf"));

    // Written into the query, not bound as a parameter: SQLite uses the
    // index of pending deliveries only when it can see the condition.
    const pending = sql`${deliveries.status} = 'pending'`;

    const list = Effect.fn("DeliveryRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: DeliveryId | undefined;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus | undefined;
      readonly destination: string | undefined;
    }) {
      const rows = yield* db
        .select()
        .from(deliveries)
        .where(
          and(
            query.before ? lt(deliveries.id, query.before) : undefined,
            query.notBefore ? gte(deliveries.id, query.notBefore) : undefined,
            query.status === undefined
              ? undefined
              : eq(deliveries.status, query.status),
            query.destination === undefined
              ? undefined
              : eq(deliveries.destination, query.destination),
          ),
        )
        .orderBy(desc(deliveries.id))
        .limit(query.limit);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }, failAs("DeliveryRepository.list"));

    const countIn = Effect.fn("DeliveryRepository.count")(function* (query: {
      readonly limit: number;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus;
      readonly destination: string | undefined;
    }) {
      const rows = yield* db.all<{ count: number }>(countQuery(query));
      return yield* decodeCount(rows[0]?.count ?? 0);
    }, failAs("DeliveryRepository.count"));

    const ofRequest = Effect.fn("DeliveryRepository.ofRequest")(function* (
      id: RequestId,
    ) {
      const rows = yield* db
        .select()
        .from(deliveries)
        .where(eq(deliveries.requestId, id))
        .orderBy(asc(deliveries.id));
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }, failAs("DeliveryRepository.ofRequest"));

    const countsByRequest = Effect.fn("DeliveryRepository.countsByRequest")(
      function* (ids: ReadonlyArray<RequestId>) {
        const counts = new Map<
          RequestId,
          { pending: number; delivered: number; failed: number }
        >();
        if (ids.length === 0) {
          return counts;
        }
        const rows = yield* db
          .select({
            requestId: deliveries.requestId,
            status: deliveries.status,
            count: count(),
          })
          .from(deliveries)
          .where(inArray(deliveries.requestId, [...ids]))
          .groupBy(deliveries.requestId, deliveries.status);
        for (const row of yield* decodeCounts(rows)) {
          const entry = counts.get(row.requestId) ?? {
            pending: 0,
            delivered: 0,
            failed: 0,
          };
          entry[row.status] = row.count;
          counts.set(row.requestId, entry);
        }
        return counts;
      },
      failAs("DeliveryRepository.countsByRequest"),
    );

    const pendingCount = Effect.gen(function* () {
      const rows = yield* db
        .select({ count: count() })
        .from(deliveries)
        .where(pending);
      return yield* decodeCount(rows[0]?.count ?? 0);
    }).pipe(
      failAs("DeliveryRepository.pendingCount"),
      Effect.withSpan("DeliveryRepository.pendingCount"),
    );

    const due = Effect.fn("DeliveryRepository.due")(function* (query: {
      readonly now: DateTime.Utc;
      readonly limit: number;
    }) {
      const rows = yield* db
        .select()
        .from(deliveries)
        .where(
          and(
            pending,
            lte(deliveries.dueAt, DateTime.toEpochMillis(query.now)),
          ),
        )
        .orderBy(asc(deliveries.dueAt))
        .limit(query.limit);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }, failAs("DeliveryRepository.due"));

    const oldestForMachine = Effect.fn("DeliveryRepository.oldestForMachine")(
      function* (now: DateTime.Utc) {
        const rows = yield* oldestForMachineQuery(db, now);
        const [row] = yield* decodeDeliveryRows(rows);
        return row === undefined
          ? Option.none<Delivery>()
          : Option.some(toDelivery(row));
      },
      failAs("DeliveryRepository.oldestForMachine"),
    );

    const nextDue = Effect.gen(function* () {
      const rows = yield* db
        .select({ dueAt: min(deliveries.dueAt) })
        .from(deliveries)
        .where(pending);
      return Option.fromNullishOr(yield* decodeMillis(rows[0]?.dueAt ?? null));
    }).pipe(
      failAs("DeliveryRepository.nextDue"),
      Effect.withSpan("DeliveryRepository.nextDue"),
    );

    const save = Effect.fn("DeliveryRepository.save")(function* (
      changed: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
    ) {
      const logRows = yield* ChangeLog.rows(events, {
        encode: encodeEvent,
        subjectId,
      });

      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          for (const delivery of changed) {
            yield* tx
              .update(deliveries)
              .set(changes(delivery))
              .where(eq(deliveries.id, delivery.id));
          }
          if (logRows.length > 0) {
            yield* tx.insert(changeLog).values(logRows);
          }
        }),
      );
    }, failAs("DeliveryRepository.save"));

    const replay = Effect.fn("DeliveryRepository.replay")(function* (input: {
      readonly reopened: ReadonlyArray<Delivery>;
      readonly created: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
    }) {
      const logRows = yield* ChangeLog.rows(input.events, {
        encode: encodeEvent,
        subjectId,
      });
      // How many each request is given, so its count is added to once.
      const added = new Map<RequestId, number>();
      for (const delivery of input.created) {
        added.set(delivery.requestId, (added.get(delivery.requestId) ?? 0) + 1);
      }

      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          for (const delivery of input.reopened) {
            yield* tx
              .update(deliveries)
              .set(changes(delivery))
              .where(eq(deliveries.id, delivery.id));
          }
          if (input.created.length > 0) {
            yield* tx.insert(deliveries).values(input.created.map(deliveryRow));
          }
          for (const [requestId, count] of added) {
            yield* tx
              .update(requests)
              .set({ deliveryCount: sql`${requests.deliveryCount} + ${count}` })
              .where(eq(requests.id, requestId));
          }
          if (logRows.length > 0) {
            yield* tx.insert(changeLog).values(logRows);
          }
        }),
      );
    }, failAs("DeliveryRepository.replay"));

    const recordAttempt = Effect.fn("DeliveryRepository.recordAttempt")(
      function* (
        delivery: Delivery,
        attempt: Attempt,
        at: DateTime.Utc,
        events: ReadonlyArray<DeliveryEvent>,
      ) {
        const outcome = yield* encodeOutcome(attempt.outcome);
        const logRows = yield* ChangeLog.rows(events, {
          encode: encodeEvent,
          subjectId,
        });

        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.insert(attempts).values({
              id: attempt.id,
              deliveryId: attempt.deliveryId,
              number: attempt.number,
              url: attempt.url,
              startedAt: DateTime.toEpochMillis(attempt.startedAt),
              durationMillis: attempt.durationMillis,
              outcome,
            });
            yield* tx
              .update(deliveries)
              .set(changes(delivery))
              .where(eq(deliveries.id, delivery.id));
            const counted = StatsRows.attemptRecorded(
              delivery,
              attempt.durationMillis,
              at,
            );
            yield* tx
              .insert(deliveryStats)
              .values(counted.values)
              .onConflictDoUpdate(counted.onConflict);
            if (logRows.length > 0) {
              yield* tx.insert(changeLog).values(logRows);
            }
          }),
        );
      },
      failAs("DeliveryRepository.recordAttempt"),
    );

    return DeliveryRepository.of({
      findById,
      attemptsOf,
      list,
      ofRequest,
      count: countIn,
      countsByRequest,
      pendingCount,
      due,
      oldestForMachine,
      nextDue,
      save,
      replay,
      recordAttempt,
    });
  }),
);
