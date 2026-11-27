/** `DeliveryRepository` on the environment database. */
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import { Attempt, AttemptOutcome } from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import {
  Delivery,
  DeliveryStatus,
  TimeoutSeconds,
} from "@durablehooks/delivery/domain/Delivery";
import {
  DeliveryEvent,
  subjectId,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { and, asc, desc, eq, lt, lte, min, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { attempts, changeLog, deliveries } from "./schema.ts";

const OutcomeJson = Schema.toCodecJson(AttemptOutcome);

const DeliveryRow = Schema.Struct({
  id: DeliveryId,
  environmentId: EnvironmentId,
  requestId: RequestId,
  destination: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  timeoutSeconds: TimeoutSeconds,
  status: DeliveryStatus,
  createdAt: Schema.DateTimeUtcFromMillis,
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  responseStatus: Schema.NullOr(Schema.Int),
  dueAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  claimedUntil: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});

const AttemptRow = Schema.Struct({
  id: AttemptId,
  deliveryId: DeliveryId,
  number: Schema.Int,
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
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(DeliveryEvent));

const millisOrNull = (time: DateTime.Utc | null): number | null =>
  time === null ? null : DateTime.toEpochMillis(time);

/** A delivery as a row of `deliveries`. */
export const deliveryRow = (
  delivery: Delivery,
): typeof deliveries.$inferInsert => ({
  id: delivery.id,
  environmentId: delivery.environmentId,
  requestId: delivery.requestId,
  destination: delivery.destination,
  url: delivery.url,
  timeoutSeconds: delivery.timeoutSeconds,
  status: delivery.status,
  createdAt: DateTime.toEpochMillis(delivery.createdAt),
  completedAt: millisOrNull(delivery.completedAt),
  responseStatus: delivery.responseStatus,
  dueAt: millisOrNull(delivery.dueAt),
  claimedUntil: millisOrNull(delivery.claimedUntil),
});

/** The columns of a delivery that change after it is created. */
const changes = (delivery: Delivery) => {
  const row = deliveryRow(delivery);
  return {
    status: row.status,
    completedAt: row.completedAt,
    responseStatus: row.responseStatus,
    dueAt: row.dueAt,
    claimedUntil: row.claimedUntil,
  };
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
        : Option.some(new Delivery(row));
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

    const list = Effect.fn("DeliveryRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: DeliveryId | undefined;
    }) {
      const rows = yield* db
        .select()
        .from(deliveries)
        .where(query.before ? lt(deliveries.id, query.before) : undefined)
        .orderBy(desc(deliveries.id))
        .limit(query.limit);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map((row) => new Delivery(row));
    }, failAs("DeliveryRepository.list"));

    // Written into the query, not bound as a parameter: SQLite uses the
    // index of pending deliveries only when it can see the condition.
    const pending = sql`${deliveries.status} = 'pending'`;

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
      return decoded.map((row) => new Delivery(row));
    }, failAs("DeliveryRepository.due"));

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

    const recordAttempt = Effect.fn("DeliveryRepository.recordAttempt")(
      function* (
        delivery: Delivery,
        attempt: Attempt,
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
              startedAt: DateTime.toEpochMillis(attempt.startedAt),
              durationMillis: attempt.durationMillis,
              outcome,
            });
            yield* tx
              .update(deliveries)
              .set(changes(delivery))
              .where(eq(deliveries.id, delivery.id));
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
      due,
      nextDue,
      save,
      recordAttempt,
    });
  }),
);
