/** `DeliveryRepository` on the environment database. */
import type { Direction } from "@durablehooks/delivery/domain/RequestOrigin";
import { EndpointGeneration } from "@durablehooks/kernel/EndpointGeneration";
import {
  DeliveryRepository,
  type HandOut,
  type WithClaim,
} from "@durablehooks/delivery/application/DeliveryRepository";
import {
  Attempt,
  AttemptOutcome,
  OutcomeKind,
  Responded,
  ResponseHeaders,
} from "@durablehooks/delivery/domain/Attempt";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import {
  Delivery,
  DeliveryStatus,
  DeliveryVia,
  maxWaitForMachine,
  sentNothing,
  TimeoutSeconds,
} from "@durablehooks/delivery/domain/Delivery";
import {
  type RequestDeliveries,
  noDeliveries,
} from "@durablehooks/delivery/domain/DeliveryCounts";
import {
  DeliveryEvent,
  subjectId,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { IssueStep } from "@durablehooks/delivery/domain/IssueStep";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { SentHeaders } from "@durablehooks/delivery/domain/SentHeaders";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Billable from "@durablehooks/usage/domain/Billable";
import * as Hour from "@durablehooks/usage/domain/Hour";
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import * as IssueRows from "./IssueRows.ts";
import * as MeterRows from "./MeterRows.ts";
import {
  attempts,
  changeLog,
  deliveries,
  deliveryStats,
  destinationAttempts,
  requests,
  usageHours,
} from "./schema.ts";
import * as StatsRows from "./StatsRows.ts";

const OutcomeJson = Schema.toCodecJson(AttemptOutcome);

const DeliveryRow = Schema.Struct({
  id: DeliveryId,
  environmentId: EnvironmentId,
  requestId: RequestId,
  source: Schema.NullOr(Schema.String),
  destination: Schema.NonEmptyString,
  queuedSubscribers: Schema.NullOr(Schema.Array(Schema.String)),
  queuedVersion: Schema.NullOr(Schema.Int),
  endpointGeneration: Schema.NullOr(EndpointGeneration),
  endpointRetryLimit: Schema.NullOr(Schema.Int),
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

const decodeWithClaim = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...DeliveryRow.fields,
      lastClaim: Schema.NullOr(
        Schema.Union([ClaimId, Schema.Literal("fresh")]),
      ),
    }),
  ),
);

const AttemptRow = Schema.Struct({
  id: AttemptId,
  deliveryId: DeliveryId,
  number: Schema.Int,
  url: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtcFromMillis,
  durationMillis: Schema.Int,
  outcome: OutcomeJson,
});

/** An attempt's row whole: what it sent, and its response's headers. */
const WholeAttemptRow = Schema.Struct({
  ...AttemptRow.fields,
  sentHeaders: Schema.NullOr(Schema.toCodecJson(SentHeaders)),
  responseHeaders: Schema.NullOr(Schema.toCodecJson(ResponseHeaders)),
});

const decodeDeliveryRows = Schema.decodeUnknownEffect(
  Schema.Array(DeliveryRow),
);
const decodeAttemptRows = Schema.decodeUnknownEffect(Schema.Array(AttemptRow));
const decodeWholeAttemptRows = Schema.decodeUnknownEffect(
  Schema.Array(WholeAttemptRow),
);
const encodeOutcome = Schema.encodeEffect(OutcomeJson);
const encodeSentHeaders = Schema.encodeEffect(Schema.toCodecJson(SentHeaders));
const encodeResponseHeaders = Schema.encodeEffect(
  Schema.toCodecJson(ResponseHeaders),
);

/**
 * An outcome as its column keeps it, and its response's headers apart:
 * the column a list reads stays small.
 */
const splitOutcome = (outcome: AttemptOutcome) =>
  outcome._tag === "Responded" && outcome.headers !== undefined
    ? {
        outcome: new Responded({
          status: outcome.status,
          contentType: outcome.contentType,
          bodyExcerpt: outcome.bodyExcerpt,
        }),
        headers: outcome.headers,
      }
    : { outcome, headers: null };
const decodeMillis = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.DateTimeUtcFromMillis),
);
const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      requestId: RequestId,
      status: DeliveryStatus,
      destination: DeliveryRow.fields.destination,
      readyAt: DeliveryRow.fields.readyAt,
      createdAt: DeliveryRow.fields.createdAt,
      attemptCount: DeliveryRow.fields.attemptCount,
      lastOutcome: DeliveryRow.fields.lastOutcome,
      lastDurationMillis: DeliveryRow.fields.lastDurationMillis,
      responseStatus: DeliveryRow.fields.responseStatus,
      count: Schema.Int,
    }),
  ),
);
const decodeCount = Schema.decodeUnknownEffect(Schema.Int);
const decodePending = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      destination: Schema.String,
      source: Schema.NullOr(Schema.String),
      pending: Schema.Int,
      retrying: Schema.Int,
      nextAttemptAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
    }),
  ),
);
const decodeFailed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      destination: Schema.String,
      source: Schema.NullOr(Schema.String),
      failed: Schema.Int,
    }),
  ),
);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(DeliveryEvent));

const millisOrNull = (time: DateTime.Utc | null): number | null =>
  time === null ? null : DateTime.toEpochMillis(time);

/**
 * A delivery from its decoded row. One stored before retries has no
 * `ready_at`: it was ready when it was created.
 */
const toDelivery = ({
  queuedSubscribers,
  queuedVersion,
  endpointGeneration,
  endpointRetryLimit,
  ...row
}: typeof DeliveryRow.Type): Delivery =>
  new Delivery({
    ...row,
    ...(queuedSubscribers === null ? {} : { queuedSubscribers }),
    ...(queuedVersion === null ? {} : { queuedVersion }),
    ...(endpointRetryLimit === null ? {} : { endpointRetryLimit }),
    ...(endpointGeneration === null ? {} : { endpointGeneration }),
    readyAt: row.readyAt ?? row.createdAt,
  });

/** A delivery as a row of `deliveries`. */
export const deliveryRow = (
  delivery: Delivery,
): typeof deliveries.$inferInsert => ({
  id: delivery.id,
  environmentId: delivery.environmentId,
  requestId: delivery.requestId,
  source: delivery.source,
  destination: delivery.destination,
  queuedSubscribers: delivery.queuedSubscribers ?? null,
  queuedVersion: delivery.queuedVersion ?? null,
  endpointGeneration: delivery.endpointGeneration ?? null,
  endpointRetryLimit: delivery.endpointRetryLimit ?? null,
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
  lastClaim: "fresh",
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
    queuedSubscribers: row.queuedSubscribers,
    queuedVersion: row.queuedVersion,
    url: row.url,
    timeoutSeconds: row.timeoutSeconds,
    endpointRetryLimit: row.endpointRetryLimit,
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
 * `id` order and stepping over the few a machine holds or that have waited
 * out `maxWaitForMachine` since they were last ready (the sweep gives those
 * up). `ready_at` is `NULL` on deliveries from before retries, which were
 * ready when they were created. Without statistics,
 * which nothing ever gathers in an environment's database, SQLite's planner
 * may prefer another index, such as `deliveries_pending_due_at`, and walk
 * every pending delivery. So the index is named with `INDEXED BY`: SQLite then uses it or refuses
 * the statement, and never quietly reads another. The condition is written
 * into the SQL as well, because SQLite uses a partial index only when it
 * can see that the query implies the index's own.
 */
export const oldestForMachineQuery = (
  db: Database["Service"],
  now: DateTime.Utc,
) => {
  const nowMillis = DateTime.toEpochMillis(now);
  const readyAfter = DateTime.toEpochMillis(
    DateTime.subtractDuration(now, maxWaitForMachine),
  );
  return db
    .select()
    .from(deliveries)
    .where(
      eq(
        deliveries.id,
        sql`(
          SELECT id FROM deliveries INDEXED BY deliveries_pending_listen_id
          WHERE status = 'pending' AND via = 'listen'
            AND (claimed_until IS NULL OR claimed_until <= ${nowMillis})
            AND coalesce(ready_at, created_at) > ${readyAfter}
          ORDER BY id
          LIMIT 1
        )`,
      ),
    )
    .limit(1);
};

/**
 * The query behind `pendingForMachine`, exported so a test can read its
 * plan: the whole of `deliveries_pending_listen_id`, named for the reason
 * `oldestForMachineQuery` gives.
 */
export const pendingForMachineQuery = (db: Database["Service"]) =>
  db
    .select()
    .from(deliveries)
    .where(
      inArray(
        deliveries.id,
        sql`(
          SELECT id FROM deliveries INDEXED BY deliveries_pending_listen_id
          WHERE status = 'pending' AND via = 'listen'
        )`,
      ),
    )
    .orderBy(asc(deliveries.id));

/**
 * The query behind `due`, exported so a test can read its plan.
 *
 * Only pending deliveries are in `deliveries_pending_due_at`, so the sweep
 * reads a few rows however many an environment has settled. As with
 * `oldestForMachineQuery`, writing the index's condition out is not enough
 * on its own: with no statistics SQLite may prefer another index (an index
 * that began with `status` once had it sort every pending delivery to find
 * the earliest). So the index is named with `INDEXED BY`, and read in
 * `due_at` order up to the limit.
 */
export const dueQuery = (
  db: Database["Service"],
  query: { readonly now: DateTime.Utc; readonly limit: number },
) =>
  db
    .select()
    .from(deliveries)
    .where(
      inArray(
        deliveries.id,
        sql`(
          SELECT id FROM deliveries INDEXED BY deliveries_pending_due_at
          WHERE status = 'pending'
            AND due_at <= ${DateTime.toEpochMillis(query.now)}
          ORDER BY due_at
          LIMIT ${query.limit}
        )`,
      ),
    )
    .orderBy(asc(deliveries.dueAt), asc(deliveries.id));

/**
 * The statement behind `nextDue`, exported so a test can read its plan: the
 * first entry of `deliveries_pending_due_at`, named for the reason
 * `dueQuery` gives.
 */
export const nextDueStatement = sql`
  SELECT min(due_at) AS dueAt FROM deliveries INDEXED BY deliveries_pending_due_at
  WHERE status = 'pending'
`;

/**
 * The statements behind `pendingByDestination`, exported so a test can
 * read their plans.
 *
 * Both walk `deliveries_pending_due_at`, named with `INDEXED BY` for the
 * reason `dueQuery` gives, the soonest due first, and stop at their limit:
 * `pendingStatement` groups the first `limit` pending deliveries' rows by
 * destination and source, counting those with attempts behind them
 * (retrying) apart, and `pendingBeyondStatement` says whether there is
 * one more, reading the index alone.
 */
export const pendingStatement = (limit: number) => sql`
  SELECT destination, source, count(*) AS pending,
    sum(attempt_count > 0) AS retrying,
    min(CASE WHEN attempt_count > 0 THEN coalesce(ready_at, created_at) END)
      AS nextAttemptAt
  FROM (
    SELECT destination, source, ready_at, created_at, attempt_count
    FROM deliveries INDEXED BY deliveries_pending_due_at
    WHERE status = 'pending'
    ORDER BY due_at
    LIMIT ${limit}
  )
  GROUP BY destination, source
`;

export const pendingBeyondStatement = (limit: number) => sql`
  SELECT count(*) AS count FROM (
    SELECT 1 FROM deliveries INDEXED BY deliveries_pending_due_at
    WHERE status = 'pending'
    LIMIT ${limit + 1}
  )
`;

/**
 * The statement behind `failedByDestination`, exported so a test can read
 * its plan.
 *
 * It walks `deliveries_failed_completed_at`, the failed deliveries alone
 * by when each last failed, from `since` (milliseconds) on, and reads the
 * index alone: whatever an environment failed before the window, or
 * however long ago a delivery was made, only the window's are read, and
 * no more than `limit`. Grouping comes after the limit, so it cannot read
 * further.
 */
export const failedStatement = (since: number, limit: number) => sql`
  SELECT destination, source, count(*) AS failed
  FROM (
    SELECT destination, source
    FROM deliveries INDEXED BY deliveries_failed_completed_at
    WHERE status = 'failed' AND completed_at >= ${since}
    LIMIT ${limit}
  )
  GROUP BY destination, source
`;

/**
 * The query behind `lastAttemptTo`, exported so a test can read its
 * plan: the attempt `destination_attempts` names, by the primary keys of
 * both.
 */
export const latestAttemptQuery = (
  db: Database["Service"],
  destination: string,
) =>
  db
    .select()
    .from(attempts)
    .where(
      eq(
        attempts.id,
        sql`(
          SELECT ${destinationAttempts.attemptId} FROM ${destinationAttempts}
          WHERE ${destinationAttempts.destination} = ${destination}
        )`,
      ),
    )
    .limit(1);

/**
 * What `lastAttemptTo` reads for a destination `destination_attempts` has
 * no row of, tried only before it was kept: the last attempt of its newest
 * delivery that has had one. Its deliveries newest first on
 * `deliveries_destination_id`, named so the planner never prefers another
 * index, past those not yet tried, to the first that
 * was; then its attempts on `attempts_delivery_id`, the last one.
 * Exported so a test can read its plan.
 */
export const lastAttemptQuery = (
  db: Database["Service"],
  destination: string,
) =>
  db
    .select()
    .from(attempts)
    .where(
      eq(
        attempts.deliveryId,
        sql`(
          SELECT id FROM deliveries INDEXED BY deliveries_destination_id
          WHERE destination = ${destination} AND attempt_count > 0
          ORDER BY id DESC
          LIMIT 1
        )`,
      ),
    )
    .orderBy(desc(attempts.number))
    .limit(1);

/**
 * Where the deliveries in one state are read from, for a list and a count.
 * The state is written into the SQL, not bound, as `pending` is everywhere
 * else: one of four known words, picked here, never the caller's text,
 * and SQLite uses a partial index only when it can see its condition.
 *
 * - Pending: `deliveries_pending_due_at`, named with `INDEXED BY` so the
 *   planner, which has no statistics in an environment's database, never
 *   walks the table instead. It holds only what is pending, in `due_at`
 *   order, so a list reads every pending delivery and sorts them: few,
 *   since a delivery is pending only until it settles.
 * - Failed: `deliveries_failed_id`, in `id` order, named the same way.
 * - Cancelled: `deliveries_cancelled_id`, the same, written only by a
 *   cancel.
 * - Delivered: nearly every row, so the primary key from the newest down
 *   (or `deliveries_destination_id` for one destination) finds a page
 *   after reading little more than it. No index of it is kept, since one
 *   would be written by every claim and attempt.
 */
const inState = (status: DeliveryStatus) =>
  ({
    pending: {
      from: sql`deliveries INDEXED BY deliveries_pending_due_at`,
      where: sql`status = 'pending'`,
      newestFirst: sql``,
    },
    failed: {
      from: sql`deliveries INDEXED BY deliveries_failed_id`,
      where: sql`status = 'failed'`,
      newestFirst: sql` ORDER BY id DESC`,
    },
    cancelled: {
      from: sql`deliveries INDEXED BY deliveries_cancelled_id`,
      where: sql`status = 'cancelled'`,
      newestFirst: sql` ORDER BY id DESC`,
    },
    delivered: {
      from: sql`deliveries`,
      where: sql`status = 'delivered'`,
      newestFirst: sql` ORDER BY id DESC`,
    },
  })[status];

/**
 * The query behind `list`, exported so a test can read its plan. Narrowed
 * to a state, the page's identifiers are read where `inState` says, then
 * its rows by primary key.
 */
// The reserved @recipient marker is outside ingest's source grammar.
// Apply the predicate before LIMIT, including the indexed state subquery.
const directionClause = (direction: Direction | undefined) =>
  direction === "outgoing"
    ? sql`source GLOB '@*'`
    : direction === "incoming"
      ? sql`(source IS NULL OR source NOT GLOB '@*')`
      : undefined;
const directionAnd = (direction: Direction | undefined) =>
  direction === undefined ? sql`` : sql` AND ${directionClause(direction)}`;
export const listQuery = (
  db: Database["Service"],
  query: {
    readonly limit: number;
    readonly before: DeliveryId | undefined;
    readonly notBefore: DeliveryId | undefined;
    readonly status: DeliveryStatus | undefined;
    readonly direction?: Direction | undefined;
    readonly destination: string | undefined;
  },
) => {
  const bounds = and(
    directionClause(query.direction),
    query.before ? lt(deliveries.id, query.before) : undefined,
    query.notBefore ? gte(deliveries.id, query.notBefore) : undefined,
    query.destination === undefined
      ? undefined
      : eq(deliveries.destination, query.destination),
  );
  if (query.status === undefined) {
    return db
      .select()
      .from(deliveries)
      .where(bounds)
      .orderBy(desc(deliveries.id))
      .limit(query.limit);
  }
  const { from, where } = inState(query.status);
  const before =
    query.before === undefined ? sql`` : sql` AND id < ${query.before}`;
  const notBefore =
    query.notBefore === undefined ? sql`` : sql` AND id >= ${query.notBefore}`;
  const destination =
    query.destination === undefined
      ? sql``
      : sql` AND destination = ${query.destination}`;
  return db
    .select()
    .from(deliveries)
    .where(
      inArray(
        deliveries.id,
        sql`(
          SELECT id FROM ${from}
          WHERE ${where}${before}${notBefore}${destination}${directionAnd(query.direction)}
          ORDER BY id DESC
          LIMIT ${query.limit}
        )`,
      ),
    )
    .orderBy(desc(deliveries.id));
};

/**
 * The query behind `count`, exported so a test can read its plan.
 *
 * It counts the rows of a subquery that stops at `limit`, so it reads no
 * more than that many matches however many there are: `count(*)` over the
 * state itself would read every one. The subquery reads where `inState`
 * says, from the newest down where that is the order it is kept in
 * (`newestFirst`): failed ones off their index, delivered ones off the
 * primary key, so a destination that recovered after many failures does
 * not have every failure read to reach what it delivered since. Pending
 * ones are read in their index's own order, by `due_at`: the count up to
 * the cap is the same in any order, and ordering them would sort them.
 */
export const countQuery = (query: {
  readonly limit: number;
  readonly notBefore: DeliveryId | undefined;
  readonly status: DeliveryStatus;
  readonly direction?: Direction | undefined;
  readonly destination: string | undefined;
}) => {
  const { from, where, newestFirst } = inState(query.status);
  const notBefore =
    query.notBefore === undefined ? sql`` : sql` AND id >= ${query.notBefore}`;
  const destination =
    query.destination === undefined
      ? sql``
      : sql` AND destination = ${query.destination}`;
  return sql<{ count: number }>`
    SELECT count(*) AS count FROM (
      SELECT 1 FROM ${from}
      WHERE ${where}${notBefore}${destination}${directionAnd(query.direction)}${newestFirst}
      LIMIT ${query.limit}
    )
  `;
};

export const layer = Layer.effect(
  DeliveryRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const findWithClaim = Effect.fn("DeliveryRepository.findWithClaim")(
      function* (id: DeliveryId) {
        const rows = yield* db
          .select()
          .from(deliveries)
          .where(eq(deliveries.id, id))
          .limit(1);
        const [row] = yield* decodeWithClaim(rows);
        return row === undefined
          ? Option.none<WithClaim>()
          : Option.some({
              delivery: toDelivery(row),
              lastClaim: row.lastClaim,
            });
      },
      failAs("DeliveryRepository.findWithClaim"),
    );

    const findById = (id: DeliveryId) =>
      Effect.map(
        findWithClaim(id),
        Option.map((row) => row.delivery),
      );

    const attemptsOf = Effect.fn("DeliveryRepository.attemptsOf")(function* (
      id: DeliveryId,
    ) {
      // Not what was sent nor the response's headers: `attempt` reads
      // those, for one.
      const rows = yield* db
        .select({
          id: attempts.id,
          deliveryId: attempts.deliveryId,
          number: attempts.number,
          url: attempts.url,
          startedAt: attempts.startedAt,
          durationMillis: attempts.durationMillis,
          outcome: attempts.outcome,
        })
        .from(attempts)
        .where(eq(attempts.deliveryId, id))
        .orderBy(asc(attempts.number));
      const decoded = yield* decodeAttemptRows(rows);
      return decoded.map((row) => new Attempt(row));
    }, failAs("DeliveryRepository.attemptsOf"));

    const attempt = Effect.fn("DeliveryRepository.attempt")(function* (
      deliveryId: DeliveryId,
      attemptId: AttemptId,
    ) {
      const rows = yield* db
        .select()
        .from(attempts)
        .where(
          and(eq(attempts.id, attemptId), eq(attempts.deliveryId, deliveryId)),
        )
        .limit(1);
      const [row] = yield* decodeWholeAttemptRows(rows);
      if (row === undefined) {
        return Option.none();
      }
      const { sentHeaders, responseHeaders, ...kept } = row;
      const outcome =
        kept.outcome._tag === "Responded" && responseHeaders !== null
          ? new Responded({
              status: kept.outcome.status,
              contentType: kept.outcome.contentType,
              bodyExcerpt: kept.outcome.bodyExcerpt,
              headers: responseHeaders,
            })
          : kept.outcome;
      return Option.some({
        attempt: new Attempt({ ...kept, outcome }),
        sent: sentHeaders,
      });
    }, failAs("DeliveryRepository.attempt"));

    const list = Effect.fn("DeliveryRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: DeliveryId | undefined;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus | undefined;
      readonly direction?: Direction | undefined;
      readonly destination: string | undefined;
    }) {
      const rows = yield* listQuery(db, query);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }, failAs("DeliveryRepository.list"));

    const countIn = Effect.fn("DeliveryRepository.count")(function* (query: {
      readonly limit: number;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus;
      readonly direction?: Direction | undefined;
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
        const counts = new Map<RequestId, RequestDeliveries>();
        if (ids.length === 0) {
          return counts;
        }
        // One value bound per request: a page is at most 100 today, the
        // whole budget, so the list is split rather than trusted to stay
        // so. The groups are by request, so no two runs share one.
        const runs = yield* Effect.forEach(
          BoundParameters.chunks(ids, 1),
          (run) =>
            db
              .select({
                requestId: deliveries.requestId,
                status: deliveries.status,
                // SQLite's bare columns are used only for a group of one,
                // and only if this request has no other status group.
                destination: deliveries.destination,
                readyAt: deliveries.readyAt,
                createdAt: deliveries.createdAt,
                attemptCount: deliveries.attemptCount,
                lastOutcome: deliveries.lastOutcome,
                lastDurationMillis: deliveries.lastDurationMillis,
                responseStatus: deliveries.responseStatus,
                count: count(),
              })
              .from(deliveries)
              .where(inArray(deliveries.requestId, [...run]))
              .groupBy(deliveries.requestId, deliveries.status),
        );
        for (const row of yield* decodeCounts(runs.flat())) {
          const previous = counts.get(row.requestId);
          const {
            requestId,
            count: total,
            createdAt,
            readyAt,
            ...singleDelivery
          } = row;
          counts.set(requestId, {
            counts: {
              ...(previous?.counts ?? noDeliveries),
              [row.status]: total,
            },
            ...(previous === undefined &&
              total === 1 && {
                singleDelivery: {
                  ...singleDelivery,
                  readyAt: readyAt ?? createdAt,
                },
              }),
          });
        }
        return counts;
      },
      failAs("DeliveryRepository.countsByRequest"),
    );

    const pendingCount = Effect.gen(function* () {
      const rows = yield* db
        .select({ count: count() })
        .from(deliveries)
        // Written out, not bound, so the partial index of pending ones,
        // which counts them without reading a row, can be seen to match.
        .where(sql`${deliveries.status} = 'pending'`);
      return yield* decodeCount(rows[0]?.count ?? 0);
    }).pipe(
      failAs("DeliveryRepository.pendingCount"),
      Effect.withSpan("DeliveryRepository.pendingCount"),
    );

    const pendingByDestination = Effect.fn(
      "DeliveryRepository.pendingByDestination",
    )(function* (limit: number) {
      const rows = yield* db.all<Record<string, unknown>>(
        pendingStatement(limit),
      );
      const pending = yield* db.all<{ count: number }>(
        pendingBeyondStatement(limit),
      );
      return {
        rows: yield* decodePending(rows),
        more: (yield* decodeCount(pending[0]?.count ?? 0)) > limit,
      };
    }, failAs("DeliveryRepository.pendingByDestination"));

    const failedByDestination = Effect.fn(
      "DeliveryRepository.failedByDestination",
    )(function* (query: {
      readonly since: DateTime.Utc;
      readonly limit: number;
    }) {
      // One more than the limit: reading it says there are more.
      const rows = yield* decodeFailed(
        yield* db.all<Record<string, unknown>>(
          failedStatement(DateTime.toEpochMillis(query.since), query.limit + 1),
        ),
      );
      const read = rows.reduce((sum, row) => sum + row.failed, 0);
      return read > query.limit
        ? { rows: [], more: true }
        : { rows, more: false };
    }, failAs("DeliveryRepository.failedByDestination"));

    const lastAttemptTo = Effect.fn("DeliveryRepository.lastAttemptTo")(
      function* (destination: string) {
        const latest = yield* latestAttemptQuery(db, destination);
        const rows =
          latest.length > 0 ? latest : yield* lastAttemptQuery(db, destination);
        const [row] = yield* decodeAttemptRows(rows);
        return row === undefined
          ? Option.none<Attempt>()
          : Option.some(new Attempt(row));
      },
      failAs("DeliveryRepository.lastAttemptTo"),
    );

    const due = Effect.fn("DeliveryRepository.due")(function* (query: {
      readonly now: DateTime.Utc;
      readonly limit: number;
    }) {
      const rows = yield* dueQuery(db, query);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }, failAs("DeliveryRepository.due"));

    const oldestForMachine = Effect.fn("DeliveryRepository.oldestForMachine")(
      function* (now: DateTime.Utc) {
        const rows = yield* oldestForMachineQuery(db, now);
        const [row] = yield* decodeWithClaim(rows);
        return row === undefined
          ? Option.none<WithClaim>()
          : Option.some({
              delivery: toDelivery(row),
              lastClaim: row.lastClaim,
            });
      },
      failAs("DeliveryRepository.oldestForMachine"),
    );

    const hasLegacyInFlight = Effect.fn("DeliveryRepository.hasLegacyInFlight")(
      function* (now: DateTime.Utc) {
        const rows = yield* db.all<{ id: string }>(sql`
          SELECT id FROM deliveries INDEXED BY deliveries_pending_listen_id
          WHERE status = 'pending' AND via = 'listen'
            AND last_claim IS NULL AND claimed_until > ${DateTime.toEpochMillis(now)}
          LIMIT 1
        `);
        return rows.length !== 0;
      },
      failAs("DeliveryRepository.hasLegacyInFlight"),
    );

    const pendingForMachine = Effect.gen(function* () {
      const rows = yield* pendingForMachineQuery(db);
      const decoded = yield* decodeDeliveryRows(rows);
      return decoded.map(toDelivery);
    }).pipe(
      failAs("DeliveryRepository.pendingForMachine"),
      Effect.withSpan("DeliveryRepository.pendingForMachine"),
    );

    const nextDue = Effect.gen(function* () {
      const rows = yield* db.all<{ dueAt: unknown }>(nextDueStatement);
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
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
        }),
      );
    }, failAs("DeliveryRepository.save"));

    const saveIfUnchanged = Effect.fn("DeliveryRepository.saveIfUnchanged")(
      function* (
        changed: ReadonlyArray<{
          readonly read: Delivery;
          readonly next: Delivery;
          readonly events: ReadonlyArray<DeliveryEvent>;
          readonly handedOut?: HandOut;
        }>,
      ) {
        const withLog = yield* Effect.forEach(changed, (change) => {
          const { handedOut } = change;
          return Effect.all({
            logRows: ChangeLog.rows(change.events, {
              encode: encodeEvent,
              subjectId,
            }),
            handedOut:
              handedOut === undefined
                ? Effect.succeed(undefined)
                : encodeSentHeaders(handedOut.headers).pipe(
                    Effect.map((headers) => ({
                      ...handedOut,
                      headers,
                    })),
                  ),
          }).pipe(Effect.map((encoded) => ({ ...change, ...encoded })));
        });

        return yield* db.transaction((tx) =>
          Effect.gen(function* () {
            const stored: Array<DeliveryId> = [];
            for (const { read, next, logRows, handedOut } of withLog) {
              // `IS` compares as `=` does, and also matches null to null.
              const updated = yield* tx
                .update(deliveries)
                .set(
                  handedOut === undefined
                    ? changes(next)
                    : {
                        ...changes(next),
                        handedOutHeaders: handedOut.headers,
                        lastClaim: handedOut.claimId,
                      },
                )
                .where(
                  and(
                    eq(deliveries.id, read.id),
                    eq(deliveries.status, read.status),
                    eq(deliveries.attemptCount, read.attemptCount),
                    eq(deliveries.retries, read.retries),
                    // A request replay can refresh only the subscriber
                    // snapshot while the claim is waiting for signing.
                    sql`${deliveries.queuedVersion} IS ${read.queuedVersion ?? null}`,
                    sql`${deliveries.queuedSubscribers} IS ${read.queuedSubscribers === undefined ? null : JSON.stringify(read.queuedSubscribers)}`,
                    // Stored as `NULL` on deliveries from before retries,
                    // which read as their `created_at`.
                    sql`coalesce(${deliveries.readyAt}, ${deliveries.createdAt}) = ${DateTime.toEpochMillis(read.readyAt)}`,
                    sql`${deliveries.dueAt} IS ${millisOrNull(read.dueAt)}`,
                    sql`${deliveries.claimedUntil} IS ${millisOrNull(read.claimedUntil)}`,
                    handedOut === undefined
                      ? undefined
                      : sql`${deliveries.lastClaim} IS ${handedOut.previous}`,
                  ),
                )
                .returning({ id: deliveries.id });
              if (updated.length > 0) {
                stored.push(read.id);
                yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
                  tx.insert(changeLog).values(run),
                );
              }
            }
            return stored;
          }),
        );
      },
      failAs("DeliveryRepository.saveIfUnchanged"),
    );

    const replay = Effect.fn("DeliveryRepository.replay")(function* (input: {
      readonly reopened: ReadonlyArray<Delivery>;
      readonly created: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
    }) {
      const logRows = yield* ChangeLog.rows(input.events, {
        encode: encodeEvent,
        subjectId,
      });
      // How many each request is given, so its count is added to once, and
      // when: a delivery is metered in the hour it was created.
      const added = new Map<RequestId, { count: number; at: DateTime.Utc }>();
      for (const delivery of input.created) {
        added.set(delivery.requestId, {
          count: (added.get(delivery.requestId)?.count ?? 0) + 1,
          at: delivery.createdAt,
        });
      }

      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          for (const delivery of input.reopened) {
            yield* tx
              .update(deliveries)
              .set(changes(delivery))
              .where(eq(deliveries.id, delivery.id));
          }
          yield* BoundParameters.insertAll(
            deliveries,
            input.created.map(deliveryRow),
            (run) => tx.insert(deliveries).values(run),
          );
          // A test event's deliveries are on no meter: the update says
          // which requests are, at no statement of its own. A replay
          // creates its deliveries at one moment, so this is one upsert.
          const hours = new Map<
            number,
            { count: number; billable: number; at: DateTime.Utc }
          >();
          for (const [requestId, { count, at }] of added) {
            const updated = yield* tx
              .update(requests)
              .set({ deliveryCount: sql`${requests.deliveryCount} + ${count}` })
              .where(eq(requests.id, requestId))
              .returning({ test: requests.test, bodySize: requests.bodySize });
            for (const row of updated) {
              if (row.test) {
                continue;
              }
              const hour = Hour.millisOf(at);
              const sofar = hours.get(hour);
              hours.set(hour, {
                count: (sofar?.count ?? 0) + count,
                billable:
                  (sofar?.billable ?? 0) +
                  Billable.ofCreated(row.bodySize, count),
                at,
              });
            }
          }
          for (const { count, billable, at } of hours.values()) {
            const counted = MeterRows.deliveriesCreated(at, count, billable);
            if (counted !== undefined) {
              yield* tx
                .insert(usageHours)
                .values(counted.values)
                .onConflictDoUpdate(counted.onConflict);
            }
          }
          yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
            tx.insert(changeLog).values(run),
          );
        }),
      );
    }, failAs("DeliveryRepository.replay"));

    const recordAttempt = Effect.fn("DeliveryRepository.recordAttempt")(
      function* (
        before: WithClaim,
        delivery: Delivery,
        attempt: Attempt,
        at: DateTime.Utc,
        events: ReadonlyArray<DeliveryEvent>,
        issueStep: IssueStep,
      ) {
        const split = splitOutcome(attempt.outcome);
        const outcome = yield* encodeOutcome(split.outcome);
        const responseHeaders =
          split.headers === null
            ? null
            : yield* encodeResponseHeaders(split.headers);
        const logRows = yield* ChangeLog.rows(events, {
          encode: encodeEvent,
          subjectId,
        });

        return yield* db.transaction((tx) =>
          Effect.gen(function* () {
            // Check inside the transaction that takes this claim's headers
            // and records the attempt, issues, counts and log together.
            const [current] = yield* tx
              .select({ headers: deliveries.handedOutHeaders })
              .from(deliveries)
              .where(
                and(
                  eq(deliveries.id, delivery.id),
                  eq(deliveries.status, "pending"),
                  eq(deliveries.attemptCount, before.delivery.attemptCount),
                  sql`${deliveries.claimedUntil} IS ${millisOrNull(before.delivery.claimedUntil)}`,
                  sql`${deliveries.lastClaim} IS ${before.lastClaim}`,
                ),
              );
            if (current === undefined) return false;
            yield* tx.insert(attempts).values({
              id: attempt.id,
              deliveryId: attempt.deliveryId,
              number: attempt.number,
              url: attempt.url,
              startedAt: DateTime.toEpochMillis(attempt.startedAt),
              durationMillis: attempt.durationMillis,
              outcome,
              // What the hand-out this attempt answers sent, which the
              // delivery holds no longer. The sweep giving up a delivery
              // no machine took sent nothing, whatever a lapsed take did.
              sentHeaders: sentNothing(delivery, attempt)
                ? null
                : current.headers,
              responseHeaders,
            });
            yield* tx
              .update(deliveries)
              .set({ ...changes(delivery), handedOutHeaders: null })
              .where(eq(deliveries.id, delivery.id));
            // The destination's latest attempt, unless one that started
            // later was recorded first.
            yield* tx
              .insert(destinationAttempts)
              .values({
                destination: delivery.destination,
                attemptId: attempt.id,
                startedAt: DateTime.toEpochMillis(attempt.startedAt),
              })
              .onConflictDoUpdate({
                target: destinationAttempts.destination,
                set: {
                  attemptId: sql`excluded.attempt_id`,
                  startedAt: sql`excluded.started_at`,
                },
                setWhere: sql`excluded.started_at >= ${destinationAttempts.startedAt}`,
              });
            const counted = StatsRows.attemptRecorded(
              delivery,
              attempt.durationMillis,
              at,
            );
            yield* tx
              .insert(deliveryStats)
              .values(counted.values)
              .onConflictDoUpdate(counted.onConflict);
            // Only a successful hosted send needs the indexed request lookup.
            // retries resets on replay, so a repeated success alone never counts as recovery.
            const verifiedDispatch =
              delivery.isDispatched &&
              delivery.status === "delivered" &&
              (yield* tx
                .select({ id: requests.id })
                .from(requests)
                .where(
                  sql`${requests.id} = ${delivery.requestId} AND ${requests.test} = 0 AND ${requests.verification} = 'verified'`,
                )).length > 0;
            const metered = MeterRows.attemptRecorded(
              delivery,
              attempt,
              at,
              verifiedDispatch,
            );
            yield* tx
              .insert(usageHours)
              .values(metered.values)
              .onConflictDoUpdate(metered.onConflict);
            yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
              tx.insert(changeLog).values(run),
            );
            // What it did to its destination's issues, its events after
            // the attempt's in the log.
            yield* IssueRows.write(tx, issueStep, delivery);
            return true;
          }),
        );
      },
      failAs("DeliveryRepository.recordAttempt"),
    );

    return DeliveryRepository.of({
      findById,
      findWithClaim,
      attemptsOf,
      attempt,
      list,
      ofRequest,
      count: countIn,
      countsByRequest,
      pendingCount,
      pendingByDestination,
      failedByDestination,
      lastAttemptTo,
      due,
      oldestForMachine,
      hasLegacyInFlight,
      pendingForMachine,
      nextDue,
      save,
      saveIfUnchanged,
      replay,
      recordAttempt,
    });
  }),
);
