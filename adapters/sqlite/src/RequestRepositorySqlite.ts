/**
 * `RequestRepository` on the environment database.
 *
 * Rows are decoded with Schema on the way out, so a row that does not have
 * the shape the table promises fails as a `PersistenceError` here and never
 * reaches a use case.
 *
 * A request's verdict is four columns, `NULL` together when it has none:
 * its status and mode, which a list is narrowed by, its reason's tag, and
 * the rest (the scheme's name and the check) as JSON.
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
import {
  Verification,
  type VerificationFilter,
  VerificationMode,
  VerificationStatus,
} from "@durablehooks/delivery/domain/Verification";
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

const verdictColumns = {
  verification: requests.verification,
  verificationMode: requests.verificationMode,
  verificationReason: requests.verificationReason,
  verificationDetail: requests.verificationDetail,
  test: requests.test,
};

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
  ...verdictColumns,
};

/** The verdict's columns, as they come out of the table. */
const VerdictRow = Schema.Struct({
  verification: Schema.NullOr(VerificationStatus),
  verificationMode: Schema.NullOr(VerificationMode),
  verificationReason: Schema.NullOr(Schema.String),
  verificationDetail: Schema.NullOr(
    Schema.Struct({ scheme: Schema.String, check: Schema.Unknown }),
  ),
  test: Schema.Boolean,
});
type VerdictRow = typeof VerdictRow.Type;

const decodeVerification = Schema.decodeUnknownEffect(
  Schema.NullOr(Verification),
);

/**
 * A row's verdict: none when its status is `NULL`, else the four columns
 * read as one, which fails if any of them is missing.
 */
const verificationOf = (row: VerdictRow) =>
  decodeVerification(
    row.verification === null
      ? null
      : {
          status: row.verification,
          mode: row.verificationMode,
          reason: row.verificationReason,
          scheme: row.verificationDetail?.scheme,
          check: row.verificationDetail?.check,
        },
  );

/** The verdict's columns for a request about to be stored. */
const verdictValues = (request: ReceivedRequest) => {
  const verification = request.verification;
  return {
    verification: verification?.status ?? null,
    verificationMode: verification?.mode ?? null,
    verificationReason: verification?.reason ?? null,
    verificationDetail:
      verification === null
        ? null
        : { scheme: verification.scheme, check: verification.check },
    test: request.test,
  };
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
  ...VerdictRow.fields,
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
  ...VerdictRow.fields,
});

const decodeSummaryRows = Schema.decodeUnknownEffect(Schema.Array(SummaryRow));
const decodeRequestRow = Schema.decodeUnknownEffect(RequestRow);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(DeliveryEvent));

/** What a list of requests is narrowed by. */
export interface ListQuery {
  readonly limit: number;
  readonly before: RequestId | undefined;
  readonly notBefore: RequestId | undefined;
  readonly source: string | undefined;
  readonly deliveries: "failed" | "pending" | "none" | undefined;
  readonly verification: VerificationFilter | undefined;
}

/**
 * The statement that lists requests, newest first: exported so its plan
 * can be checked (`Migrations.test.ts`).
 */
export const listQuery = (db: Database["Service"], query: ListQuery) => {
  const { deliveries: state } = query;
  // Written out, not bound, so the index of failed verdicts can be
  // seen to match.
  const verdict =
    query.verification === "verified"
      ? sql`${requests.verification} = 'verified'`
      : query.verification === "failed"
        ? sql`${requests.verification} = 'failed'`
        : query.verification === "none"
          ? sql`${requests.verification} IS NULL`
          : undefined;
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
                // Narrowed by verdict here, not outside, so the page
                // is still `limit` long: its request, by primary key.
                verdict === undefined
                  ? undefined
                  : sql`EXISTS (SELECT 1 FROM ${requests} WHERE ${requests.id} = ${deliveries.requestId} AND ${verdict})`,
              ),
            )
            .orderBy(desc(deliveries.requestId))
            .limit(query.limit),
        )
      : undefined;

  return db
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
          verdict,
        ),
    )
    .orderBy(desc(requests.id))
    .limit(query.limit);
};

/**
 * The statement that reads a source's newest failed request: exported so
 * its plan can be checked (`Migrations.test.ts`). The index's condition is
 * written into the SQL, which SQLite must see to use a partial index, and
 * the index is named, as the sweep's queries name theirs: with no
 * statistics, the planner could prefer `requests_source_id` and walk every
 * request of the source.
 */
export const lastFailureQuery = (db: Database["Service"], source: string) =>
  db
    .select({
      id: requests.id,
      receivedAt: requests.receivedAt,
      reason: requests.verificationReason,
      mode: requests.verificationMode,
    })
    .from(requests)
    .where(
      inArray(
        requests.id,
        sql`(
          SELECT id FROM requests INDEXED BY requests_failed_verification_source
          WHERE verification = 'failed' AND source = ${source}
          ORDER BY id DESC
          LIMIT 1
        )`,
      ),
    );

const LastFailureRow = Schema.Struct({
  id: RequestId,
  receivedAt: Schema.DateTimeUtcFromMillis,
  reason: Schema.String,
  mode: VerificationMode,
});
const decodeLastFailureRows = Schema.decodeUnknownEffect(
  Schema.Array(LastFailureRow),
);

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
            ...verdictValues(request),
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

    const list = Effect.fn("RequestRepository.list")(function* (
      query: ListQuery,
    ) {
      const rows = yield* listQuery(db, query);
      const decoded = yield* decodeSummaryRows(rows);
      return yield* Effect.forEach(decoded, (row) =>
        Effect.map(
          verificationOf(row),
          (verification) =>
            new ReceivedRequestSummary({ ...row, verification }),
        ),
      );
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
      const decoded = yield* decodeRequestRow(row);
      return Option.some(
        new ReceivedRequest({
          ...decoded,
          verification: yield* verificationOf(decoded),
        }),
      );
    }, failAs("RequestRepository.findById"));

    const lastFailure = Effect.fn("RequestRepository.lastFailure")(function* (
      source: string,
    ) {
      const rows = yield* decodeLastFailureRows(
        yield* lastFailureQuery(db, source),
      );
      return Option.map(Option.fromNullishOr(rows[0]), (row) => ({
        requestId: row.id,
        at: row.receivedAt,
        reason: row.reason,
        held: row.mode === "enforce",
      }));
    }, failAs("RequestRepository.lastFailure"));

    return RequestRepository.of({ add, list, findById, lastFailure });
  }),
);
