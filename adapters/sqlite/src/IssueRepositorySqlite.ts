/** `IssueRepository` on the environment database. */
import { IssueRepository } from "@durablehooks/delivery/application/IssueRepository";
import type { IssueFilter } from "@durablehooks/delivery/application/IssuePage";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { Issue } from "@durablehooks/delivery/domain/Issue";
import type { IssueEvent } from "@durablehooks/delivery/domain/IssueEvent";
import type { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { Effect, Layer, Option, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import * as IssueRows from "./IssueRows.ts";
import { issues } from "./schema.ts";

const decodeCount = Schema.decodeUnknownEffect(Schema.Int);

/**
 * The query behind `list`, exported so a test can read its plan. Newest
 * first: by the primary key for every issue, on `issues_live_id` for the
 * live ones, and on `issues_state_id` for one state, each named with
 * `INDEXED BY` so the planner, which has no statistics in an environment's
 * database, never picks another.
 */
export const listQuery = (query: {
  readonly limit: number;
  readonly before: IssueId | undefined;
  readonly state: IssueFilter | undefined;
}) => {
  const index =
    query.state === undefined
      ? sql``
      : query.state === "live"
        ? sql` INDEXED BY issues_live_id`
        : sql` INDEXED BY issues_state_id`;
  const conditions: Array<SQL> = [
    ...(query.state === undefined ? [] : [IssueRows.stateIs(query.state)]),
    ...(query.before === undefined ? [] : [sql`id < ${query.before}`]),
  ];
  const where =
    conditions.length === 0 ? sql`` : sql` WHERE ${and(...conditions)}`;
  return sql`
    SELECT id, environment_id AS environmentId, destination, kind, state,
      first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt,
      attempts_failed AS attemptsFailed,
      deliveries_affected AS deliveriesAffected,
      last, acknowledged, resolved, 0 AS hasDelivery
    FROM issues${index}${where}
    ORDER BY id DESC
    LIMIT ${query.limit}
  `;
};

/**
 * The statement behind `liveCount`, exported so a test can read its plan:
 * the live issues on `issues_live_id`, up to `limit`, read from the index
 * alone.
 */
export const liveCountStatement = (limit: number) => sql`
  SELECT count(*) AS count FROM (
    SELECT 1 FROM issues INDEXED BY issues_live_id
    WHERE state <> 'resolved'
    LIMIT ${limit}
  )
`;

export const layer = Layer.effect(
  IssueRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const liveOf = Effect.fn("IssueRepository.liveOf")(function* (
      destination: string,
      delivery: DeliveryId,
    ) {
      const rows = yield* db.all<Record<string, unknown>>(
        IssueRows.liveOfStatement(destination, delivery),
      );
      return yield* IssueRows.decodeLiveRows(rows);
    }, failAs("IssueRepository.liveOf"));

    const findById = Effect.fn("IssueRepository.findById")(function* (
      id: IssueId,
    ) {
      const rows = yield* db
        .select()
        .from(issues)
        .where(eq(issues.id, id))
        .limit(1);
      const [issue] = yield* IssueRows.decode(rows);
      return Option.fromNullishOr(issue);
    }, failAs("IssueRepository.findById"));

    const list = Effect.fn("IssueRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: IssueId | undefined;
      readonly state: IssueFilter | undefined;
    }) {
      const rows = yield* db.all<Record<string, unknown>>(listQuery(query));
      const live = yield* IssueRows.decodeLiveRows(rows);
      return live.map(({ issue }) => issue);
    }, failAs("IssueRepository.list"));

    const liveCount = Effect.fn("IssueRepository.liveCount")(function* (
      limit: number,
    ) {
      const rows = yield* db.all<{ count: number }>(liveCountStatement(limit));
      return yield* decodeCount(rows[0]?.count ?? 0);
    }, failAs("IssueRepository.liveCount"));

    const save = Effect.fn("IssueRepository.save")(function* (
      issue: Issue,
      events: ReadonlyArray<IssueEvent>,
    ) {
      yield* db.transaction((tx) =>
        IssueRows.write(
          tx,
          {
            saved: [issue],
            counts: null,
            resolved: issue.isLive ? [] : [issue.id],
            events,
          },
          null,
        ),
      );
    }, failAs("IssueRepository.save"));

    return IssueRepository.of({ liveOf, findById, list, liveCount, save });
  }),
);
