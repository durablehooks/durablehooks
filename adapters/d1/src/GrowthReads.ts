/** Minimal directory and usage projections for operator growth reporting.
 * Join across databases with shared environment IDs only. Keep the membership
 * check and billing details inside the control database. */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceRef } from "@durablehooks/usage/domain/UsageScope";
import { Paid } from "@durablehooks/billing/domain/Paid";
import { sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import type { ControlDatabase } from "./ControlDatabase.ts";
import type { UsageDatabase } from "./UsageDatabase.ts";
import { StoredDate } from "./authTables.ts";

const Directory = Schema.Array(
  Schema.Struct({
    workspace: WorkspaceRef,
    created: StoredDate,
    environment: Schema.NullOr(EnvironmentId),
    paid: Schema.NullOr(Paid),
    converted: Schema.Int,
  }),
);
const Activity = Schema.Array(
  Schema.Struct({
    workspace: WorkspaceRef,
    receipt: Schema.NullOr(Schema.Int),
    activation: Schema.NullOr(Schema.Int),
    recovered: Schema.Int,
    d7: Schema.Int,
    d30: Schema.Int,
  }),
);
export type Directory = typeof Directory.Type;
export type Activity = typeof Activity.Type;

export const directory = Effect.fn("GrowthReads.directory")(function* (
  db: ControlDatabase["Service"],
  now: number,
  operators: readonly string[],
  excluded: readonly string[],
) {
  return yield* Schema.decodeUnknownEffect(Directory)(
    yield* db.all(sql`
 WITH excluded AS (SELECT value id FROM json_each(${JSON.stringify(excluded)}))
 SELECT o.id workspace, o."createdAt" created, e.id environment,
 CASE WHEN json_extract(p.details,'$.subscription.status')='active'
 AND json_extract(p.details,'$.subscription.start') <= ${now}
 AND json_extract(p.details,'$.subscription.end') > ${now}
 THEN json_extract(p.details,'$.subscription.plan') END paid,
 CASE WHEN json_extract(p.details,'$.subscription.plan') IS NOT NULL OR json_extract(p.details,'$.cycle') > 0 THEN 1 ELSE 0 END converted
 FROM organization o LEFT JOIN environments e ON e.workspace_id=o.id AND e.local_to IS NULL
 LEFT JOIN workspace_plans p ON p.workspace_id=o.id
 WHERE o.id NOT IN (SELECT id FROM excluded)
 AND o.id NOT IN (SELECT workspace_id FROM environments WHERE id IN (SELECT id FROM excluded))
 AND NOT EXISTS (SELECT 1 FROM member m JOIN user u ON u.id=m."userId"
 WHERE m."organizationId"=o.id AND lower(trim(u.email)) IN (SELECT value FROM json_each(${JSON.stringify(operators)})))`),
  );
}, failAs("GrowthReads.directory"));

/** Collapse fanout across environments before measuring the return day.
 * Restrict reads to three sparse indexed meters and the signup window. */
export const activity = Effect.fn("GrowthReads.activity")(function* (
  db: UsageDatabase["Service"],
  rows: Directory,
  from: number,
  until: number,
) {
  const owners = rows.flatMap((r) =>
    r.environment === null ? [] : [[r.environment, r.workspace]],
  );
  return yield* Schema.decodeUnknownEffect(Activity)(
    yield* db.all(sql`
 WITH owners AS (SELECT value ->> 0 environment, value ->> 1 workspace FROM json_each(${JSON.stringify(owners)})),
 facts AS MATERIALIZED (
 SELECT o.workspace, h.hour, h.meter, h.quantity FROM owners o
 CROSS JOIN usage_hourly h ON o.environment=h.environment_id
 WHERE h.hour >= ${from} AND h.hour < ${until} AND h.quantity > 0
 AND h.meter IN ('verified_receipts','verified_dispatches','verified_recoveries')),
 receipts AS (
 SELECT workspace, min(hour) receipt FROM facts WHERE meter='verified_receipts' GROUP BY workspace),
 firsts AS (
 SELECT r.workspace, r.receipt,
 min(hour) FILTER (WHERE meter='verified_dispatches') activation,
 coalesce(sum(quantity) FILTER (WHERE meter='verified_recoveries'),0) recovered
 FROM receipts r JOIN facts f ON f.workspace=r.workspace AND f.hour>=r.receipt
 GROUP BY r.workspace)
 SELECT f.*, max(CASE WHEN r.hour/86400000 = f.activation/86400000 + 7 THEN 1 ELSE 0 END) d7,
 max(CASE WHEN r.hour/86400000 = f.activation/86400000 + 30 THEN 1 ELSE 0 END) d30
 FROM firsts f LEFT JOIN facts r ON r.workspace=f.workspace AND r.meter='verified_receipts'
 GROUP BY f.workspace`),
  );
}, failAs("GrowthReads.activity"));

/** Platform cost includes internal traffic too. An empty ledger is unknown. */
export const billable = Effect.fn("GrowthReads.billable")(function* (
  db: UsageDatabase["Service"],
  from: number,
  until: number,
) {
  const rows = yield* db.all(
    sql`SELECT sum(quantity) units FROM usage_daily WHERE meter='billable' AND day>=${from} AND day<${until}`,
  );
  return (yield* Schema.decodeUnknownEffect(
    Schema.Struct({ units: Schema.NullOr(Schema.Int) }),
  )(rows[0])).units;
}, failAs("GrowthReads.billable"));
