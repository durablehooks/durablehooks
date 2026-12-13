/**
 * `RequestRepository` on the environment database.
 *
 * Rows are decoded with Schema on the way out, so a row that does not have
 * the shape the table promises fails as a `PersistenceError` here and never
 * reaches a use case.
 *
 * A request's verdict is four columns, `NULL` together when it has none:
 * its status and mode, which a list is narrowed by, its reason's tag, and
 * the rest (the scheme's name and the check) as JSON. Checking a held
 * request again (`recheck`) rewrites those four, and only over a request
 * still held.
 *
 * A request's event type is a column of its own, written when it is
 * stored. The values a list's columns show (`fields`) are read from the
 * bodies where they are stored, by SQLite's JSON functions, so a page of
 * bodies of up to 5 MiB each is never brought into the object. A search
 * (`matching`) is read the same way: its terms are conditions on the
 * stored body and headers, for a bounded handful of rows at a time.
 */
import type { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import {
  RequestRepository,
  type PriorPublication,
  type PublicationClaim,
} from "@durablehooks/delivery/application/RequestRepository";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import {
  DeliveryEvent,
  subjectId,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import {
  capped,
  type FieldPath,
  type FieldValues,
  jsonPath,
  maxValueLength,
} from "@durablehooks/delivery/domain/FieldPath";
import { HttpMethod } from "@durablehooks/delivery/domain/HttpMethod";
import {
  Headers,
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import * as RequestIds from "@durablehooks/delivery/domain/RequestId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Cutoffs } from "@durablehooks/delivery/domain/Retention";
import {
  bodyBytes,
  booleanOf,
  containing,
  numberOf,
  type SearchTerm,
  type SearchTerms,
} from "@durablehooks/delivery/domain/SearchQuery";
import {
  isHeld,
  Verification,
  type VerificationFilter,
  VerificationMode,
  VerificationStatus,
} from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { and, desc, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { deliveryRow } from "./DeliveryRepositorySqlite.ts";
import { failAs } from "./failAs.ts";
import * as MeterRows from "./MeterRows.ts";
import {
  attempts,
  changeLog,
  deliveries,
  issueDeliveries,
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
  eventType: requests.eventType,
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

/** A verdict's four columns, `NULL` together for none. */
const verdictOnly = (verification: Verification | null) => ({
  verification: verification?.status ?? null,
  verificationMode: verification?.mode ?? null,
  verificationReason: verification?.reason ?? null,
  verificationDetail:
    verification === null
      ? null
      : { scheme: verification.scheme, check: verification.check },
});

/** The verdict's columns for a request about to be stored. */
const verdictValues = (request: ReceivedRequest) => ({
  ...verdictOnly(request.verification),
  test: request.test,
});

/**
 * A held request, written out, not bound: the index of held requests is
 * used only when its condition can be seen.
 */
const heldCondition = sql`verification = 'failed' AND verification_mode = 'enforce'`;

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
  eventType: Schema.NullOr(Schema.String),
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
  eventType: Schema.NullOr(Schema.String),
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
  /** None received before this: `notBefore` alone lets in the few stored just after it. */
  readonly receivedSince?: DateTime.Utc | undefined;
  readonly source: string | undefined;
  readonly deliveries: "failed" | "pending" | "none" | undefined;
  readonly origin?: RequestOrigin | undefined;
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
  const received =
    query.receivedSince === undefined
      ? undefined
      : gte(requests.receivedAt, DateTime.toEpochMillis(query.receivedSince));
  // What must hold of a delivery's request, by primary key, inside the
  // subquery that finds requests from their deliveries: narrowed there,
  // not outside, so the page is still `limit` long.
  const origin =
    query.origin === undefined
      ? undefined
      : query.origin === "outgoing"
        ? sql`${requests.publishKey} IS NOT NULL`
        : and(
            sql`${requests.publishKey} IS NULL`,
            query.origin === "incoming"
              ? undefined
              : eq(requests.test, query.origin === "test"),
          );
  const ofItsRequest = and(verdict, received, origin);
  // A request with a delivery in one state is found from the
  // deliveries, off the partial index of that state, named with `INDEXED
  // BY` as the sweep's queries name theirs: with no statistics the planner
  // would walk every delivery by request instead. Failed ones are in
  // request order, so the newest such requests are its first entries;
  // pending ones are in `due_at` order, so all of them are read and
  // sorted, and they are few. Starting from the requests would read every
  // one of them to find a few. The state is written into the query so the
  // index can be used.
  const withDeliveryIn =
    state === "failed" || state === "pending"
      ? inArray(
          requests.id,
          sql`(
            SELECT DISTINCT request_id FROM deliveries INDEXED BY ${
              state === "failed"
                ? sql`deliveries_failed_request_id`
                : sql`deliveries_pending_due_at`
            }
            WHERE ${
              state === "failed"
                ? sql`status = 'failed'`
                : sql`status = 'pending'`
            }${query.before ? sql` AND request_id < ${query.before}` : sql``}${
              query.notBefore
                ? sql` AND request_id >= ${query.notBefore}`
                : sql``
            }${
              query.source === undefined
                ? sql``
                : sql` AND source = ${query.source}`
            }${
              ofItsRequest === undefined
                ? sql``
                : sql` AND EXISTS (SELECT 1 FROM ${requests} WHERE ${requests.id} = ${deliveries.requestId} AND ${ofItsRequest})`
            }
            ORDER BY request_id DESC
            LIMIT ${query.limit}
          )`,
        )
      : undefined;

  return db
    .select(summaryColumns)
    .from(requests)
    .where(
      withDeliveryIn !== undefined
        ? and(withDeliveryIn, received)
        : and(
            received,
            query.before ? lt(requests.id, query.before) : undefined,
            query.notBefore ? gte(requests.id, query.notBefore) : undefined,
            query.source === undefined
              ? undefined
              : eq(requests.source, query.source),
            // Written out, not bound: the index of unrouted requests is
            // used only when the condition can be seen.
            state === "none" ? sql`${requests.deliveryCount} = 0` : undefined,
            verdict,
            origin,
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

/**
 * The statement that reads held requests' identifiers, newest first:
 * exported so its plan can be checked (`Migrations.test.ts`). Each index
 * is named, as `lastFailureQuery`'s is: with no statistics the planner
 * could walk the primary key, or a source's every request, instead.
 */
export const heldQuery = (query: {
  readonly limit: number;
  readonly before: RequestId | undefined;
  readonly source: string | undefined;
}) => {
  const index =
    query.source === undefined ? sql`requests_held` : sql`requests_held_source`;
  const source =
    query.source === undefined ? sql`` : sql` AND source = ${query.source}`;
  const before =
    query.before === undefined ? sql`` : sql` AND id < ${query.before}`;
  return sql<{ id: string }>`
    SELECT id FROM requests INDEXED BY ${index}
    WHERE ${heldCondition}${source}${before}
    ORDER BY id DESC
    LIMIT ${query.limit}
  `;
};

/**
 * The statement that counts a source's held requests, stopping at
 * `limit`, as `DeliveryRepositorySqlite.countQuery` does: exported so its
 * plan can be checked.
 */
export const heldCountQuery = (query: {
  readonly source: string;
  readonly limit: number;
}) => sql<{ count: number }>`
  SELECT count(*) AS count FROM (
    SELECT 1 FROM requests INDEXED BY requests_held_source
    WHERE ${heldCondition} AND source = ${query.source}
    ORDER BY id DESC
    LIMIT ${query.limit}
  )
`;

/**
 * The statement that reads `paths` from the JSON bodies of `ids`: exported
 * so its plan and what it binds can be checked (`Migrations.test.ts`,
 * `Requests.test.ts`).
 *
 * The identifiers go as one JSON value read with `json_each`, never a
 * value each, so a page of a hundred binds one value for them, and two per
 * path: at most seven however long the page. Each is found by its primary
 * key. The body is a blob, which SQLite's JSON functions would read as
 * its binary JSON, so it is read as text; one that is not valid JSON is
 * passed over (`json_valid`), as `->` would fail on it. `->` gives the
 * value as JSON text (`"usd"`, `1200`, `true`, `{"a":1}`), `NULL` where
 * there is nothing; it is cut a character past the longest shown, so
 * `capped` can tell one that was longer.
 */
export const fieldsQuery = (
  ids: ReadonlyArray<RequestId>,
  paths: ReadonlyArray<FieldPath>,
) => {
  const text = sql`CAST(body AS TEXT)`;
  const columns = paths.map(
    (path, index) =>
      sql`CASE WHEN json_valid(${text}) THEN substr(${text} -> ${jsonPath(path)}, 1, ${sql.raw(String(maxValueLength + 1))}) END AS ${sql.raw(`f${index}`)}`,
  );
  return sql<Record<string, unknown>>`
    SELECT id, ${sql.join(columns, sql`, `)} FROM requests
    WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
  `;
};

/** `LIKE`'s escape, as `SearchQuery.containing` writes a pattern. */
const likeEscape = sql.raw(String.raw`ESCAPE '\'`);

/** A body's start, as far as a search reads it, as text. */
const searchedText = sql`CAST(substr(body, 1, ${sql.raw(String(bodyBytes))}) AS TEXT)`;
/** A body read whole as text, for its JSON: only when it is no larger. */
const wholeText = sql`CAST(body AS TEXT)`;
const searchedJson = sql`body_size <= ${sql.raw(String(bodyBytes))} AND json_valid(${wholeText})`;

/**
 * What one term asks of a row (`SearchQuery.ts`). Text and a header's
 * value are found with `LIKE`, which ignores the case of ASCII letters,
 * the text escaped so `%` and `_` are themselves. A field is read with
 * `->>`, which gives a string as text and a number as a number, so a
 * value equals a string by `=`, and a number only where the field is one
 * (`true` is read as `1`, so a boolean is asked of its type).
 */
const termCondition = (term: SearchTerm) => {
  switch (term._tag) {
    case "Text": {
      const pattern = containing(term.text);
      return sql`(${searchedText} LIKE ${pattern} ${likeEscape} OR EXISTS (SELECT 1 FROM json_each(requests.headers) AS h WHERE h.key LIKE ${pattern} ${likeEscape} OR h.value LIKE ${pattern} ${likeEscape}))`;
    }
    case "Header":
      return sql`EXISTS (SELECT 1 FROM json_each(requests.headers) AS h WHERE lower(h.key) = ${term.name} AND h.value LIKE ${containing(term.value)} ${likeEscape})`;
    case "Field": {
      const path = jsonPath(term.path);
      const number = numberOf(term.value);
      const flag = booleanOf(term.value);
      const equal = [
        sql`(${wholeText} ->> ${path}) = ${term.value}`,
        ...(number === undefined
          ? []
          : [
              sql`(json_type(${wholeText}, ${path}) IN ('integer', 'real') AND (${wholeText} ->> ${path}) = ${number})`,
            ]),
        ...(flag === undefined
          ? []
          : [
              sql`json_type(${wholeText}, ${path}) = ${sql.raw(flag ? "'true'" : "'false'")}`,
            ]),
      ];
      return sql`(CASE WHEN ${searchedJson} THEN (${sql.join(equal, sql` OR `)}) ELSE 0 END)`;
    }
  }
};

/**
 * The statement that says which of `ids` every term matches: exported so
 * its plan and what it binds can be checked (`Migrations.test.ts`,
 * `Requests.test.ts`). The identifiers go as one JSON value, as
 * `fieldsQuery`'s do, and each row is found by its primary key; a term
 * binds at most five values, so a search of eight binds at most 41.
 */
export const matchingQuery = (
  ids: ReadonlyArray<RequestId>,
  terms: SearchTerms,
) => sql<{ id: string }>`
  SELECT id FROM requests
  WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
    AND ${sql.join(terms.map(termCondition), sql` AND `)}
`;

/**
 * How far a request's identifier is expected to be made after the moment
 * it was received: the identifier is made once the request is stored,
 * after its signature was checked. Retention's rule is on `received_at`;
 * its queries bound the primary key by the cutoff and this, so they read
 * from the oldest request to a little past the cutoff, never the whole
 * table. It is a bound on what is read, not a promise: a request stored
 * later than this after it arrived is past the bound when it ages out,
 * so `beyond` counts it among what is left, and it is woken for and found
 * by a later run, once the cutoff has moved past its identifier.
 */
const madeWithin = Duration.minutes(1);

/** The lowest identifier made at or after `time` less `madeWithin`. */
const idsFrom = (time: DateTime.Utc) =>
  RequestIds.floor(DateTime.subtractDuration(time, madeWithin));

/** Past the identifier of any request received at or before `time`. */
const idsPast = (time: DateTime.Utc) =>
  RequestIds.floor(DateTime.addDuration(time, madeWithin));

/**
 * The row is not one `agedQuery` finds at `cutoff`: received after it, or
 * with an identifier past what that query reads. The held query leaves
 * out what the general one has found already, so the two fill one batch
 * between them; and what is left to age out starts here.
 */
const beyond = (cutoff: DateTime.Utc) =>
  sql`(received_at > ${DateTime.toEpochMillis(cutoff)} OR id >= ${idsPast(cutoff)})`;

/** No delivery of the request in the row is pending: written out. */
const noPendingDelivery = sql`NOT EXISTS (
  SELECT 1 FROM deliveries INDEXED BY deliveries_request_id
  WHERE deliveries.request_id = requests.id AND deliveries.status = 'pending'
)`;

/**
 * The statements that find requests retention prunes, oldest first:
 * exported so their plans can be checked (`Migrations.test.ts`). Every
 * request received at or before `cutoffs.all`, on the primary key; and
 * every held one at or before `cutoffs.held`, on the index of held requests,
 * named as `heldQuery`'s is. Neither keeps a request with a delivery
 * pending, whatever the others' statuses are.
 */
export const agedQuery = (cutoffs: Cutoffs, limit: number) => sql<{
  id: string;
}>`
  SELECT id FROM requests
  WHERE id < ${idsPast(cutoffs.all)}
    AND received_at <= ${DateTime.toEpochMillis(cutoffs.all)}
    AND ${noPendingDelivery}
  ORDER BY id
  LIMIT ${limit}
`;

export const agedHeldQuery = (cutoffs: Cutoffs, limit: number) => sql<{
  id: string;
}>`
  SELECT id FROM requests INDEXED BY requests_held
  WHERE ${heldCondition}
    AND id < ${idsPast(cutoffs.held)}
    AND received_at <= ${DateTime.toEpochMillis(cutoffs.held)}
    AND ${beyond(cutoffs.all)}
    AND ${noPendingDelivery}
  ORDER BY id
  LIMIT ${limit}
`;

/**
 * Whether a request received by `cutoff` waits on a pending delivery:
 * read off the pending deliveries, which are few, each request by its
 * primary key.
 */
export const waitingQuery = (cutoff: DateTime.Utc) => sql<{ one: number }>`
  SELECT 1 AS one FROM deliveries INDEXED BY deliveries_pending_due_at
  WHERE deliveries.status = 'pending'
    AND EXISTS (
      SELECT 1 FROM requests
      WHERE requests.id = deliveries.request_id
        AND requests.received_at <= ${DateTime.toEpochMillis(cutoff)}
    )
  LIMIT 1
`;

/**
 * When the oldest request `agedQuery` does not find at `cutoff` was
 * received, on the primary key from a little before the cutoff; and the
 * oldest such held one, on the index of held requests. Nearly always it
 * was received after the cutoff, and ages out then. One stored long after
 * it arrived may have aged out already (`madeWithin`): its time is past,
 * and the next run comes as soon as runs do.
 */
export const oldestFromQuery = (cutoff: DateTime.Utc) => sql<{
  receivedAt: number;
}>`
  SELECT received_at AS receivedAt FROM requests
  WHERE id >= ${idsFrom(cutoff)}
    AND ${beyond(cutoff)}
  ORDER BY id
  LIMIT 1
`;

export const oldestHeldFromQuery = (cutoff: DateTime.Utc) => sql<{
  receivedAt: number;
}>`
  SELECT received_at AS receivedAt FROM requests INDEXED BY requests_held
  WHERE ${heldCondition}
    AND id >= ${idsFrom(cutoff)}
    AND ${beyond(cutoff)}
  ORDER BY id
  LIMIT 1
`;

/** A list of identifiers as one bound value, read with `json_each`. */
const oneOf = (ids: ReadonlyArray<string>) =>
  sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`;

const decodeReceivedRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ receivedAt: Schema.DateTimeUtcFromMillis })),
);

const FieldRow = Schema.Struct({
  id: RequestId,
  f0: Schema.optionalKey(Schema.NullOr(Schema.String)),
  f1: Schema.optionalKey(Schema.NullOr(Schema.String)),
  f2: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeFieldRows = Schema.decodeUnknownEffect(Schema.Array(FieldRow));

const decodeIdRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: RequestId })),
);
const decodeCount = Schema.decodeUnknownEffect(Schema.Int);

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

    const receipt = Effect.fnUntraced(function* (
      tx: Pick<Database["Service"], "select">,
      publishKey: string,
      prior?: PriorPublication,
    ) {
      // Check the same input first, even if another input already owns
      // the current namespace. Both lookups use the unique key index.
      const [alternate] = prior
        ? yield* tx
            .select()
            .from(requests)
            .where(eq(requests.publishKey, prior.key))
            .limit(1)
        : [];
      const [primary] = yield* tx
        .select()
        .from(requests)
        .where(eq(requests.publishKey, publishKey))
        .limit(1);
      // A redelivery can have accepted either receipt before its approval
      // changed. Recover that decision even if both keys now exist.
      const links =
        prior && (alternate || primary)
          ? yield* tx
              .select({ id: deliveries.publicationId })
              .from(deliveries)
              .where(eq(deliveries.requestId, prior.parent))
          : [];
      const belongs = (row: typeof primary) =>
        !!row &&
        !!prior &&
        (row.headers["x-durablehooks-parent"] === prior.parent ||
          links.some((link) => link.id === row.id));
      const existing = belongs(alternate) ? alternate : (primary ?? alternate);
      if (existing) {
        const bound = belongs(existing);
        const row = yield* decodeRequestRow(existing);
        const previous = yield* tx
          .select({
            id: deliveries.id,
            destination: deliveries.destination,
            generation: deliveries.endpointGeneration,
          })
          .from(deliveries)
          .where(eq(deliveries.requestId, row.id))
          .orderBy(deliveries.id);
        return {
          bound,
          sharedOnly: !primary && !bound,
          covered: new Map(previous.map((d) => [d.destination, d.generation])),
          request: new ReceivedRequest({
            ...row,
            verification: yield* verificationOf(row),
          }),
          deliveries: yield* Schema.decodeUnknownEffect(
            Schema.Array(DeliveryId),
          )(previous.map((item) => item.id)),
        };
      }
    });
    const publication = Effect.fn("RequestRepository.publication")(function* (
      key: string,
      prior?: PriorPublication,
    ) {
      const found = yield* db.transaction((tx) => receipt(tx, key, prior));
      // Only a fresh routing decision can say whether a different
      // parent's shared receipt covers all currently authorized targets.
      return prior && !found?.bound ? undefined : found;
    }, failAs("RequestRepository.publication"));

    const add = Effect.fn("RequestRepository.add")(function* (
      request: ReceivedRequest,
      proposed: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
      publishKey?: string,
      prior?: PriorPublication,
      claim?: PublicationClaim,
    ) {
      const proposedRows = yield* ChangeLog.rows(events, {
        encode: encodeEvent,
        subjectId,
      });

      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          // Serialized with the insert. A concurrent retry must neither enqueue
          // nor meter again, even if subscriptions changed in the meantime.
          const existing =
            publishKey === undefined
              ? undefined
              : yield* receipt(tx, publishKey, prior);
          if (existing && (!prior || !claim || existing.bound)) return existing;
          // A same-key duplicate still needs a durable link for this
          // input. A different authority can conflict on shared HTTP work
          // but cannot reserve the exclusive action's ID.
          const mismatch = existing && !existing.request.hasBody(request.body);
          if (mismatch && (!existing.sharedOnly || !claim?.exclusive.length))
            return existing;
          const owed = existing
            ? proposed.filter(
                (d) =>
                  existing.sharedOnly &&
                  (claim?.exclusive.includes(d.destination) ||
                    (!mismatch &&
                      existing.covered.get(d.destination) !==
                        (d.endpointGeneration ?? null))),
              )
            : proposed;
          const sharedConflict = !!mismatch && owed.length < proposed.length;
          const subjects = existing
            ? new Set<string>([request.id, ...owed.map((d) => d.id)])
            : undefined;
          const logRows = subjects
            ? proposedRows.filter((row) => subjects.has(row.subjectId))
            : proposedRows;
          if (claim) {
            const now = yield* Clock.currentTimeMillis;
            const [owner] = yield* tx
              .select({ id: deliveries.id })
              .from(deliveries)
              .where(
                and(
                  eq(deliveries.id, claim.deliveryId),
                  eq(deliveries.requestId, claim.parent),
                  eq(deliveries.status, "pending"),
                  eq(deliveries.lastClaim, claim.claimId),
                  gt(deliveries.claimedUntil, now),
                ),
              );
            if (!owner) return "lost" as const;
            if (existing && !owed.length) {
              yield* tx
                .update(deliveries)
                .set({ publicationId: existing.request.id })
                .where(eq(deliveries.id, claim.deliveryId));
              return existing;
            }
          }
          yield* tx.insert(requests).values({
            publishKey: publishKey ?? null,
            id: request.id,
            environmentId: request.environmentId,
            receivedAt: DateTime.toEpochMillis(request.receivedAt),
            method: request.method,
            path: request.path,
            query: request.query,
            source: request.source,
            headers: sharedConflict
              ? { ...request.headers, "x-durablehooks-shared-conflict": "1" }
              : request.headers,
            contentType: request.headers["content-type"] ?? null,
            bodySize: request.body.byteLength,
            deliveryCount: owed.length,
            body: request.body,
            eventType: request.eventType,
            ...verdictValues(request),
          });
          const counted = StatsRows.requestReceived(request);
          yield* tx
            .insert(requestStats)
            .values(counted.values)
            .onConflictDoUpdate(counted.onConflict);
          const metered = MeterRows.requestStored(request, owed);
          if (metered !== undefined) {
            yield* tx
              .insert(usageHours)
              .values(metered.values)
              .onConflictDoUpdate(metered.onConflict);
          }
          // A request may be routed to more destinations than one
          // statement can store. Size each batch from the current schema.
          yield* BoundParameters.insertAll(
            deliveries,
            owed.map(deliveryRow),
            (run) => tx.insert(deliveries).values(run),
          );
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
          return { inserted: owed, sharedConflict };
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

    const fields = Effect.fn("RequestRepository.fields")(function* (
      ids: ReadonlyArray<RequestId>,
      paths: ReadonlyArray<FieldPath>,
    ) {
      const found = new Map<RequestId, FieldValues>();
      if (ids.length === 0 || paths.length === 0) {
        return found;
      }
      const rows = yield* decodeFieldRows(
        yield* db.all(fieldsQuery(ids, paths)),
      );
      for (const row of rows) {
        const read = [row.f0, row.f1, row.f2];
        found.set(
          row.id,
          Object.fromEntries(
            paths.map((path, index) => {
              const value = read[index];
              return [path, value == null ? null : capped(value)];
            }),
          ),
        );
      }
      return found;
    }, failAs("RequestRepository.fields"));

    const matching = Effect.fn("RequestRepository.matching")(function* (
      ids: ReadonlyArray<RequestId>,
      terms: SearchTerms,
    ) {
      if (ids.length === 0) {
        return new Set<RequestId>();
      }
      const rows = yield* decodeIdRows(
        yield* db.all(matchingQuery(ids, terms)),
      );
      return new Set(rows.map((row) => row.id));
    }, failAs("RequestRepository.matching"));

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

    // The summary's columns only: the body is never read.
    const findSummary = Effect.fn("RequestRepository.findSummary")(function* (
      id: RequestId,
    ) {
      const rows = yield* db
        .select(summaryColumns)
        .from(requests)
        .where(eq(requests.id, id))
        .limit(1);
      const [row] = yield* decodeSummaryRows(rows);
      if (row === undefined) {
        return Option.none<ReceivedRequestSummary>();
      }
      return Option.some(
        new ReceivedRequestSummary({
          ...row,
          verification: yield* verificationOf(row),
        }),
      );
    }, failAs("RequestRepository.findSummary"));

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

    const held = Effect.fn("RequestRepository.held")(function* (query: {
      readonly limit: number;
      readonly before: RequestId | undefined;
      readonly source: string | undefined;
    }) {
      const rows = yield* decodeIdRows(yield* db.all(heldQuery(query)));
      return rows.map((row) => row.id);
    }, failAs("RequestRepository.held"));

    const heldCount = Effect.fn("RequestRepository.heldCount")(
      function* (query: { readonly source: string; readonly limit: number }) {
        const rows = yield* db.all<{ count: number }>(heldCountQuery(query));
        return yield* decodeCount(rows[0]?.count ?? 0);
      },
      failAs("RequestRepository.heldCount"),
    );

    const recheck = Effect.fn("RequestRepository.recheck")(function* (input: {
      readonly request: ReceivedRequestSummary;
      readonly verification: Verification | null;
      readonly deliveries: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
      readonly at: DateTime.Utc;
    }) {
      const logRows = yield* ChangeLog.rows(input.events, {
        encode: encodeEvent,
        subjectId,
      });
      const released = !isHeld(input.verification);
      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          const updated = yield* tx
            .update(requests)
            .set({
              ...verdictOnly(input.verification),
              deliveryCount: sql`${requests.deliveryCount} + ${input.deliveries.length}`,
            })
            // Only over a request still held: one another check released
            // meanwhile is left as it is.
            .where(
              sql`${requests.id} = ${input.request.id} AND ${heldCondition}`,
            )
            .returning({ id: requests.id });
          if (updated.length === 0) {
            return false;
          }
          if (released) {
            // Delivered now, so counted now, as one not held is when it
            // arrives, with its deliveries. Its `requests_rejected` stays:
            // it was, then.
            const metered = MeterRows.requestReleased(
              input.request,
              input.at,
              input.deliveries,
              input.verification?.status === "verified",
            );
            if (metered !== undefined) {
              yield* tx
                .insert(usageHours)
                .values(metered.values)
                .onConflictDoUpdate(metered.onConflict);
            }
          }
          yield* BoundParameters.insertAll(
            deliveries,
            input.deliveries.map(deliveryRow),
            (run) => tx.insert(deliveries).values(run),
          );
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
          return true;
        }),
      );
    }, failAs("RequestRepository.recheck"));

    const prune = Effect.fn("RequestRepository.prune")(function* (
      cutoffs: Cutoffs,
      limit: number,
    ) {
      return yield* db.transaction((tx) =>
        Effect.gen(function* () {
          // Read and deleted in one transaction, so no delivery is made
          // pending, by a replay, between finding a request and deleting it.
          const aged = yield* decodeIdRows(
            yield* tx.all(agedQuery(cutoffs, limit)),
          );
          const found = new Set(aged.map((row) => row.id));
          if (found.size < limit) {
            const held = yield* decodeIdRows(
              yield* tx.all(agedHeldQuery(cutoffs, limit - found.size)),
            );
            for (const row of held) {
              found.add(row.id);
            }
          }
          if (found.size === 0) {
            return { requests: 0, deliveries: 0 };
          }
          const requestIds = [...found];
          const deliveryRows = yield* tx
            .select({ id: deliveries.id })
            .from(deliveries)
            .where(inArray(deliveries.requestId, oneOf(requestIds)));
          const deliveryIds = deliveryRows.map((row) => row.id);
          if (deliveryIds.length > 0) {
            yield* tx
              .delete(attempts)
              .where(inArray(attempts.deliveryId, oneOf(deliveryIds)));
            // What a live issue kept of which deliveries it counted: the
            // issue keeps its counts, and these can count nothing more.
            yield* tx
              .delete(issueDeliveries)
              .where(inArray(issueDeliveries.deliveryId, oneOf(deliveryIds)));
            yield* tx
              .delete(deliveries)
              .where(inArray(deliveries.id, oneOf(deliveryIds)));
          }
          // The log's rows about the request and its deliveries live
          // exactly as long as it does (docs/timeline.md).
          yield* tx
            .delete(changeLog)
            .where(
              inArray(
                changeLog.subjectId,
                oneOf([...requestIds, ...deliveryIds]),
              ),
            );
          yield* tx
            .delete(requests)
            .where(inArray(requests.id, oneOf(requestIds)));
          return {
            requests: requestIds.length,
            deliveries: deliveryIds.length,
          };
        }),
      );
    }, failAs("RequestRepository.prune"));

    const remaining = Effect.fn("RequestRepository.remaining")(function* (
      cutoffs: Cutoffs,
    ) {
      const prunable =
        (yield* db.all(agedQuery(cutoffs, 1))).length > 0 ||
        (yield* db.all(agedHeldQuery(cutoffs, 1))).length > 0;
      const waiting = (yield* db.all(waitingQuery(cutoffs.all))).length > 0;
      const [oldest] = yield* decodeReceivedRows(
        yield* db.all(oldestFromQuery(cutoffs.all)),
      );
      // A held request ages out sooner only when the retention is longer
      // than a held one's.
      const [oldestHeld] = DateTime.isLessThan(cutoffs.all, cutoffs.held)
        ? yield* decodeReceivedRows(
            yield* db.all(oldestHeldFromQuery(cutoffs.held)),
          )
        : [];
      return {
        prunable,
        waiting,
        oldest: oldest?.receivedAt ?? null,
        oldestHeld: oldestHeld?.receivedAt ?? null,
      };
    }, failAs("RequestRepository.remaining"));

    return RequestRepository.of({
      publication,
      add,
      list,
      fields,
      matching,
      findById,
      findSummary,
      lastFailure,
      held,
      heldCount,
      recheck,
      prune,
      remaining,
    });
  }),
);
