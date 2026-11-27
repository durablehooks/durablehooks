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
import { desc, eq, lt } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { deliveryRow } from "./DeliveryRepositorySqlite.ts";
import { failAs } from "./failAs.ts";
import { changeLog, deliveries, requests } from "./schema.ts";

const summaryColumns = {
  id: requests.id,
  environmentId: requests.environmentId,
  receivedAt: requests.receivedAt,
  method: requests.method,
  path: requests.path,
  query: requests.query,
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
            headers: request.headers,
            contentType: request.headers["content-type"] ?? null,
            bodySize: request.body.byteLength,
            body: request.body,
          });
          if (owed.length > 0) {
            yield* tx.insert(deliveries).values(owed.map(deliveryRow));
          }
          if (logRows.length > 0) {
            yield* tx.insert(changeLog).values(logRows);
          }
        }),
      );
    }, failAs("RequestRepository.add"));

    const list = Effect.fn("RequestRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
    }) {
      const rows = yield* db
        .select(summaryColumns)
        .from(requests)
        .where(query.before ? lt(requests.id, query.before) : undefined)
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
