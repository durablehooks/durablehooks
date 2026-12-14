/** Hourly server counts for PostHog. A queue retry reuses its receipt key.
 * A cron retry reuses the frozen counts and UUIDs, even after a late settle. */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import * as McpMetrics from "@durablehooks/notices/domain/McpMetrics";
import { sql } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";
import type { ControlDatabase } from "./ControlDatabase.ts";
import type { UsageDatabase } from "./UsageDatabase.ts";
import * as Growth from "./GrowthReads.ts";

type Usage = UsageDatabase["Service"];
export const hour = 3600000;
const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
const Queued = Schema.Literals([
  "page requests",
  "connections created",
  ...McpMetrics.labels,
]);
const Metric = Schema.Literals([
  ...Queued.literals,
  "signups",
  "first successful deliveries",
  "webhooks received",
  "delivery failures",
  "subscription conversions",
]);
type Totals = Record<Exclude<typeof Metric.Type, McpMetrics.Label>, number> &
  Partial<Record<McpMetrics.Label, number>>;
const Event = Schema.Struct({
  metric: Metric,
  count: Schema.Int,
  uuid: Schema.String.check(Schema.isUUID()),
});
export type Event = typeof Event.Type;
const Batch = Schema.Struct({
  hour: Schema.Int,
  events: Schema.fromJsonString(Schema.Array(Event)),
});

export const record = Effect.fn("ProductExports.record")(function* (
  db: Usage,
  receipts: ReadonlyArray<{
    readonly id: string;
    readonly hour: number;
    readonly label: typeof Queued.Type;
  }>,
) {
  yield* db.run(sql`INSERT OR IGNORE INTO product_counts(id,hour,label)
    SELECT value ->> 'id', value ->> 'hour', value ->> 'label' FROM json_each(${JSON.stringify(receipts)})`);
}, failAs("ProductExports.record"));

export const totals = Effect.fn("ProductExports.totals")(function* (
  control: ControlDatabase["Service"],
  db: Usage,
  from: number,
  operators: readonly string[],
  excluded: readonly string[],
) {
  const until = from + hour;
  const signup = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ n: Schema.Int }),
  )(
    (yield* control.all(
      sql`SELECT count(*) n FROM user WHERE "createdAt" >= ${iso(from)} AND "createdAt" < ${iso(until)}`,
    ))[0],
  );
  const queued: Partial<Record<typeof Queued.Type, number>> = {};
  const receipts = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ label: Queued, n: Schema.Int })),
  )(
    yield* db.all(
      sql`SELECT label,count(*) n FROM product_counts WHERE hour=${from} GROUP BY label`,
    ),
  );
  for (const { label, n } of receipts) queued[label] = n;
  const counts = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      requests: Schema.Int,
      failed: Schema.Int,
      conversions: Schema.Int,
    }),
  )(
    (yield* db.all(sql`SELECT
    coalesce(sum(quantity) FILTER (WHERE meter='requests'),0) requests,
    coalesce(sum(quantity) FILTER (WHERE meter='failed'),0) failed,
    (SELECT count(*) FROM (SELECT workspace_id FROM billing_periods GROUP BY workspace_id
      HAVING min(start)>=${from} AND min(start)<${until})) conversions
    FROM usage_hourly WHERE hour=${from} AND meter IN ('requests','failed')`))[0],
  );

  // Use the same eligible workspace cohort as Growth. Include earlier hours
  // so another successful dispatch never looks like a first one.
  const day = 24 * hour;
  const since = Math.floor(from / day) * day - 89 * day;
  const internal = yield* Growth.exclusions(control, db, excluded);
  const directory = yield* Growth.directory(
    control,
    until,
    operators,
    internal.workspaces,
  );
  const activity = yield* Growth.activity(
    db,
    directory.filter((r) => {
      const created = DateTime.toEpochMillis(r.created);
      return created >= since && created < until;
    }),
    since,
    until,
  );
  // Claims survive a crash before the batch is frozen. Only the same
  // hour can count a claimed workspace on retry. No ID enters the payload.
  const firsts = activity
    .filter((r) => r.activation === from)
    .map((r) => r.workspace);
  if (firsts.length)
    yield* db.run(sql`INSERT OR IGNORE INTO product_activations(workspace_id,hour)
      SELECT value,${from} FROM json_each(${JSON.stringify(firsts)})
      WHERE NOT EXISTS (SELECT 1 FROM product_exports WHERE hour=${from})`);
  const activations = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ n: Schema.Int }),
  )(
    (yield* db.all(
      sql`SELECT count(*) n FROM product_activations WHERE hour=${from}`,
    ))[0],
  );
  return {
    ...queued,
    "page requests": queued["page requests"] ?? 0,
    "connections created": queued["connections created"] ?? 0,
    signups: signup.n,
    "first successful deliveries": activations.n,
    "webhooks received": counts.requests,
    "delivery failures": counts.failed,
    "subscription conversions": counts.conversions,
  } satisfies Totals;
}, failAs("ProductExports.totals"));

const pending = Effect.fn("ProductExports.pending")(function* (
  db: Usage,
  cutoff: number,
) {
  const rows = yield* db.all(
    sql`SELECT hour, events FROM product_exports WHERE sent=0 AND hour>=${cutoff} ORDER BY hour LIMIT 1`,
  );
  return (yield* Schema.decodeUnknownEffect(Schema.Array(Batch))(rows))[0];
}, failAs("ProductExports.pending"));

/** Start with one closed hour. After that catch up in order, at most
 * one hour per tick. Bound both the receipt history and the catch-up window. */
export const next = Effect.fn("ProductExports.next")(function* <E, R>(
  db: Usage,
  now: number,
  read: (from: number) => Effect.Effect<Totals, E, R>,
) {
  const latest = Math.floor((now - 15 * 60000) / hour) * hour - hour;
  const cutoff = latest - 48 * hour;
  yield* db.run(
    sql`DELETE FROM product_counts WHERE id IN (SELECT id FROM product_counts WHERE hour < ${cutoff} LIMIT 5000)`,
  );
  yield* db.run(
    sql`DELETE FROM product_activations WHERE hour < ${cutoff - 90 * 24 * hour}`,
  );
  // Keep one checkpoint even if the entire retry window elapsed. Losing it
  // would make recovery indistinguishable from the first installation.
  yield* db.run(sql`DELETE FROM product_exports WHERE hour < ${cutoff}
    AND hour < (SELECT max(hour) FROM product_exports)`);
  const waiting = yield* pending(db, cutoff);
  if (waiting) return waiting;
  const last = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ at: Schema.NullOr(Schema.Int) }),
  )((yield* db.all(sql`SELECT max(hour) at FROM product_exports`))[0]);
  const from = last.at === null ? latest : Math.max(cutoff, last.at + hour);
  if (from > latest) return;
  const counts = yield* read(from);
  const events = Metric.literals.flatMap((metric) => {
    const count = counts[metric] ?? 0;
    return count > 0 ? [{ metric, count, uuid: crypto.randomUUID() }] : [];
  });
  yield* db.run(
    sql`INSERT OR IGNORE INTO product_exports(hour,events) VALUES (${from},${JSON.stringify(events)})`,
  );
  return yield* pending(db, cutoff);
}, failAs("ProductExports.next"));

export const sent = (db: Usage, at: number) =>
  db
    .run(sql`UPDATE product_exports SET sent=1 WHERE hour=${at}`)
    .pipe(Effect.asVoid, failAs("ProductExports.sent"));
