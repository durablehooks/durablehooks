/**
 * `RequestRepository` on the environment database.
 *
 * Rows are decoded with Schema on the way out, so a row that does not have
 * the shape the table promises fails as a `PersistenceError` here and never
 * reaches a use case.
 */
import { RequestRepository } from "@durablehooks/delivery/application/RequestRepository";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import {
  DeliveryEvent,
  subjectId,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { HttpMethod } from "@durablehooks/delivery/domain/HttpMethod";
import {
  Headers,
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { deliveryRow } from "./DeliveryRepositorySqlite.ts";
import { failAs } from "./failAs.ts";
import * as MeterRows from "./MeterRows.ts";
import {
  changeLog,
  deliveries,
  requests,
  requestStats,
  usageHours,
} from "./schema.ts";
import * as StatsRows from "./StatsRows.ts";

const summaryColumns = {
  id: requests.id,
  environmentId: requests.environmentId,
  receivedAt: requests.receivedAt,
  method: requests.method,
  path: requests.path,
  query: requests.query,
  source: requests.source,
  contentType: requests.contentType,
  bodySize: requests.bodySize,
};

const SummaryRow = Schema.Struct({
  id: RequestId,
  environmentId: EnvironmentId,
  receivedAt: Schema.DateTimeUtcFromMillis,
  method: HttpMethod,
  path: Schema.String,
  query: Schema.String,
  source: Schema.NullOr(Schema.String),
  contentType: Schema.NullOr(Schema.String),
  bodySize: Schema.Int,
});

const RequestRow = Schema.Struct({
  id: RequestId,
  environmentId: EnvironmentId,
  receivedAt: Schema.DateTimeUtcFromMillis,
  method: HttpMethod,
  path: Schema.String,
  query: Schema.String,
  source: Schema.NullOr(Schema.String),
  headers: Headers,
  body: Schema.Uint8Array,
});

const decodeSummaryRows = Schema.decodeUnknownEffect(Schema.Array(SummaryRow));
const decodeRequestRow = Schema.decodeUnknownEffect(RequestRow);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(DeliveryEvent));

export const layer = Layer.effect(
  RequestRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const add = Effect.fn("RequestRepository.add")(function* (
      request: ReceivedRequest,
      owed: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
    ) {
      const logRows = yield* ChangeLog.rows(events, {
        encode: encodeEvent,
        subjectId,
      });

      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.insert(requests).values({
            id: request.id,
            environmentId: request.environmentId,
            receivedAt: DateTime.toEpochMillis(request.receivedAt),
            method: request.method,
            path: request.path,
            query: request.query,
            source: request.source,
            headers: request.headers,
            contentType: request.headers["content-type"] ?? null,
            bodySize: request.body.byteLength,
            deliveryCount: owed.length,
            body: request.body,
          });
          const counted = StatsRows.requestReceived(request);
          yield* tx
            .insert(requestStats)
            .values(counted.values)
            .onConflictDoUpdate(counted.onConflict);
          const metered = MeterRows.requestStored(request);
          yield* tx
            .insert(usageHours)
            .values(metered.values)
            .onConflictDoUpdate(metered.onConflict);
          // A request may be routed to more destinations than one
          // statement can store: each delivery's row binds 19 values.
          yield* BoundParameters.insertAll(
            deliveries,
            owed.map(deliveryRow),
            (run) => tx.insert(deliveries).values(run),
          );
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
        }),
      );
    }, failAs("RequestRepository.add"));

    const list = Effect.fn("RequestRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
      readonly notBefore: RequestId | undefined;
      readonly source: string | undefined;
      readonly deliveries: "failed" | "pending" | "none" | undefined;
    }) {
      const { deliveries: state } = query;
      // A request with a delivery in one state is found from the
      // deliveries, whose index on state and request is in this order: the
      // newest such requests are its first rows. Starting from the requests
      // would read every one of them to find a few. The state is written
      // into the query so the index can be chosen.
      const withDeliveryIn =
        state === "failed" || state === "pending"
          ? inArray(
              requests.id,
              db
                .selectDistinct({ id: deliveries.requestId })
                .from(deliveries)
                .where(
                  and(
                    state === "failed"
                      ? sql`${deliveries.status} = 'failed'`
                      : sql`${deliveries.status} = 'pending'`,
                    query.before
                      ? lt(deliveries.requestId, query.before)
                      : undefined,
                    query.notBefore
                      ? gte(deliveries.requestId, query.notBefore)
                      : undefined,
                    query.source === undefined
                      ? undefined
                      : eq(deliveries.source, query.source),
                  ),
                )
                .orderBy(desc(deliveries.requestId))
                .limit(query.limit),
            )
          : undefined;

      const rows = yield* db
        .select(summaryColumns)
        .from(requests)
        .where(
          withDeliveryIn ??
            and(
              query.before ? lt(requests.id, query.before) : undefined,
              query.notBefore ? gte(requests.id, query.notBefore) : undefined,
              query.source === undefined
                ? undefined
                : eq(requests.source, query.source),
              // Written out, not bound: the index of unrouted requests is
              // used only when the condition can be seen.
              state === "none" ? sql`${requests.deliveryCount} = 0` : undefined,
            ),
        )
        .orderBy(desc(requests.id))
        .limit(query.limit);
      const decoded = yield* decodeSummaryRows(rows);
      return decoded.map((row) => new ReceivedRequestSummary(row));
    }, failAs("RequestRepository.list"));

    const findById = Effect.fn("RequestRepository.findById")(function* (
      id: RequestId,
    ) {
      const rows = yield* db
        .select()
        .from(requests)
        .where(eq(requests.id, id))
        .limit(1);
      const row = rows[0];
      if (row === undefined) {
        return Option.none<ReceivedRequest>();
      }
      return Option.some(new ReceivedRequest(yield* decodeRequestRow(row)));
    }, failAs("RequestRepository.findById"));

    return RequestRepository.of({ add, list, findById });
  }),
);
