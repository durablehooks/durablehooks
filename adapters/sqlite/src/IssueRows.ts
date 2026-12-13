/**
 * Issues as their rows hold them, both ways, and the writes that store what
 * an attempt or a person did to them. Shared by the two repositories that
 * write issues: `DeliveryRepositorySqlite`, inside an attempt's own
 * transaction, and `IssueRepositorySqlite`, for a person's change.
 */
import {
  Acknowledgement,
  Issue,
  IssueKind,
  IssueState,
  LastFailure,
  Resolution,
} from "@durablehooks/delivery/domain/Issue";
import {
  IssueEvent,
  subjectId,
} from "@durablehooks/delivery/domain/IssueEvent";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import type { IssueStep } from "@durablehooks/delivery/domain/IssueStep";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { inArray, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as BoundParameters from "./BoundParameters.ts";
import * as ChangeLog from "./ChangeLog.ts";
import type { Database } from "./Database.ts";
import { changeLog, issueDeliveries, issues } from "./schema.ts";

/** An issue's row, as Drizzle reads it: its JSON columns parsed. */
export const IssueRow = Schema.Struct({
  id: IssueId,
  environmentId: EnvironmentId,
  destination: Schema.String,
  kind: IssueKind,
  state: IssueState,
  firstSeenAt: Schema.DateTimeUtcFromMillis,
  lastSeenAt: Schema.DateTimeUtcFromMillis,
  attemptsFailed: Schema.Int,
  deliveriesAffected: Schema.Int,
  last: Schema.toCodecJson(LastFailure),
  acknowledged: Schema.NullOr(Schema.toCodecJson(Acknowledgement)),
  resolved: Schema.NullOr(Schema.toCodecJson(Resolution)),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(IssueRow));
const encodeRow = Schema.encodeEffect(IssueRow);
const encodeEvent = Schema.encodeEffect(Schema.toCodecJson(IssueEvent));

/** Issues from their rows, in the order read. */
export const decode = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row) => new Issue(row)),
  );

/** The transaction a repository holds while it writes. */
export type Transaction = Parameters<
  Parameters<Database["Service"]["transaction"]>[0]
>[0];

/** Every column but the identifier, as a write over a row sets them. */
const setAll = {
  state: sql`excluded.state`,
  lastSeenAt: sql`excluded.last_seen_at`,
  attemptsFailed: sql`excluded.attempts_failed`,
  deliveriesAffected: sql`excluded.deliveries_affected`,
  last: sql`excluded.last`,
  acknowledged: sql`excluded.acknowledged`,
  resolved: sql`excluded.resolved`,
};

/**
 * Stores what an attempt or a person did to issues, inside `tx`: each
 * issue as it now is, one statement each (a row binds thirteen values), the
 * delivery remembered in the issue it is new to, the resolved issues'
 * deliveries forgotten, and the events in the change log.
 */
export const write = (
  tx: Transaction,
  step: Pick<IssueStep, "saved" | "counts" | "resolved" | "events">,
  delivery: Pick<Delivery, "id" | "endpointGeneration"> | null,
) =>
  Effect.gen(function* () {
    if (
      step.saved.length === 0 &&
      step.counts === null &&
      step.resolved.length === 0 &&
      step.events.length === 0
    ) {
      return;
    }
    const rows = yield* Effect.forEach(step.saved, (issue) => encodeRow(issue));
    const logRows = yield* ChangeLog.rows(step.events, {
      encode: encodeEvent,
      subjectId,
    });
    for (const row of rows) {
      yield* tx
        .insert(issues)
        .values({
          ...row,
          endpointGeneration: delivery?.endpointGeneration ?? null,
        })
        .onConflictDoUpdate({ target: issues.id, set: setAll });
    }
    if (step.counts !== null && delivery !== null) {
      yield* tx
        .insert(issueDeliveries)
        .values({ issueId: step.counts, deliveryId: delivery.id })
        .onConflictDoNothing();
    }
    for (const run of BoundParameters.chunks(step.resolved, 1)) {
      yield* tx
        .delete(issueDeliveries)
        .where(inArray(issueDeliveries.issueId, [...run]));
    }
    yield* BoundParameters.insertAll(changeLog, logRows, (run) =>
      tx.insert(changeLog).values(run),
    );
  });

/**
 * The query behind `liveOf`, exported so a test can read its plan: a
 * destination's live issues on `issues_live_destination`, named so the
 * planner never prefers `issues_state_id`, with whether each has counted
 * `delivery`, by the primary key of `issue_deliveries`. The live condition
 * is written into the SQL, as the partial index's is, so it can be used.
 * IS matches null to null for ordinary routes and pre-generation rows.
 * A replacement with the same name has its own failures and recoveries.
 */
export const liveOfStatement = (destination: string, delivery: DeliveryId) =>
  sql`
    SELECT id, environment_id AS environmentId, destination, kind, state,
      first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt,
      attempts_failed AS attemptsFailed,
      deliveries_affected AS deliveriesAffected,
      last, acknowledged, resolved,
      EXISTS (
        SELECT 1 FROM issue_deliveries
        WHERE issue_deliveries.issue_id = issues.id
          AND issue_deliveries.delivery_id = ${delivery}
      ) AS hasDelivery
    FROM issues INDEXED BY issues_live_destination
    WHERE destination = ${destination} AND state <> 'resolved'
      AND endpoint_generation IS (
        SELECT endpoint_generation FROM deliveries WHERE id = ${delivery}
      )
  `;

/**
 * A row of `liveOfStatement`: read past Drizzle's columns, so its JSON is
 * still text.
 */
const LiveRow = Schema.Struct({
  ...IssueRow.fields,
  last: Schema.fromJsonString(Schema.toCodecJson(LastFailure)),
  acknowledged: Schema.NullOr(
    Schema.fromJsonString(Schema.toCodecJson(Acknowledgement)),
  ),
  resolved: Schema.NullOr(
    Schema.fromJsonString(Schema.toCodecJson(Resolution)),
  ),
  hasDelivery: Schema.Int,
});

const decodeLive = Schema.decodeUnknownEffect(Schema.Array(LiveRow));

/** The live issues `liveOfStatement` read, each with whether it counted. */
export const decodeLiveRows = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeLive(rows), (live) =>
    live.map(({ hasDelivery, ...row }) => ({
      issue: new Issue(row),
      hasDelivery: hasDelivery !== 0,
    })),
  );

/**
 * Whether a row is in the state a list asks for, written into the SQL,
 * never bound: one of four known words, picked here.
 */
export const stateIs = (
  filter: "open" | "acknowledged" | "resolved" | "live",
) =>
  ({
    open: sql`state = 'open'`,
    acknowledged: sql`state = 'acknowledged'`,
    resolved: sql`state = 'resolved'`,
    live: sql`state <> 'resolved'`,
  })[filter];
