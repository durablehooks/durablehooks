/**
 * `LedgerRepository` on the Usage database (`usageSchema.ts`).
 *
 * D1 binds at most 100 values to a statement, and this Drizzle build has
 * no transaction and no `db.batch` on D1, while a batch of reports is
 * thousands of values. So every statement that takes a list takes it as
 * one JSON text value, read inside the statement with `json_each`, and a
 * list longer than `rowsPerStatement` is split over several statements,
 * so no value grows past what D1 takes either. Each statement binds a
 * handful of values however long its list is: the tests' database
 * (`test/usageSupport.ts`) refuses any that binds more than 100, and
 * `test/LedgerRepositoryD1.test.ts` records the largest batch there is.
 *
 * Every write is harmless to repeat, alone or after any of the others, so a
 * batch written twice, or stopped part-way and written again, ends in the
 * same state:
 *
 * - An hour is written with its version, and a row is replaced only by a
 *   higher one, and never while any row of that hour holds a higher one: a
 *   batch with an older report, running beside one with a newer, cannot
 *   write over it. Then the hour's rows the report did not name, or named
 *   as zero, are set to zero at its version, so a total corrected down
 *   reaches the ledger. Verified meters instead use their own latest
 *   explicit version, including zero, so delayed reports can still fill
 *   gaps after a producer rollback without undoing later corrections.
 * - A day is recomputed from its hours, never added to.
 * - A report's times and reading are kept as the earliest, latest and
 *   newest, whatever order they arrive in.
 *
 * Every read names its range on the column the indexes lead with, so the
 * questions across every tenant read the window, not the table:
 * `test/LedgerRepositoryD1.test.ts` checks their plans.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { LedgerRepository } from "@durablehooks/usage/application/LedgerRepository";
import { ActiveCounts } from "@durablehooks/usage/domain/ActiveCounts";
import * as Day from "@durablehooks/usage/domain/Day";
import { DeadLetter, DeadLetters } from "@durablehooks/usage/domain/DeadLetter";
import type { EnvironmentSelection } from "@durablehooks/usage/domain/EnvironmentSelection";
import { EnvironmentStorage } from "@durablehooks/usage/domain/EnvironmentStorage";
import { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import type {
  DayKey,
  HourWrite,
  ReportNote,
  StorageDay,
} from "@durablehooks/usage/domain/LedgerBatch";
import {
  MeterCount,
  type MeterTotals,
  verifiedMeters,
} from "@durablehooks/usage/domain/Meter";
import { UsageBucket } from "@durablehooks/usage/domain/UsageBucket";
import type { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import {
  type UsageScope,
  WorkspaceRef,
} from "@durablehooks/usage/domain/UsageScope";
import type { WorkspaceSelection } from "@durablehooks/usage/domain/WorkspaceSelection";
import { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";
import { type SQL, sql } from "drizzle-orm";
import { DateTime, Duration, Effect, Layer, Schema } from "effect";
import { UsageDatabase } from "./UsageDatabase.ts";
import { usageDeadLetters } from "./usageSchema.ts";

/**
 * The most rows one statement's JSON list holds: tens of kilobytes of
 * text, well inside what D1 takes as one value and as one statement.
 */
export const rowsPerStatement = 500;

const dayMillis = Duration.toMillis(Day.length);

/** A list as the one value a statement binds, for `json_each`. */
const json = (rows: ReadonlyArray<unknown>): SQL =>
  sql`${JSON.stringify(rows)}`;

/** `items` in runs of at most `size`, in order. */
const runsOf = <A>(
  items: ReadonlyArray<A>,
  size: number = rowsPerStatement,
): Array<ReadonlyArray<A>> => {
  const runs: Array<ReadonlyArray<A>> = [];
  for (let start = 0; start < items.length; start += size) {
    runs.push(items.slice(start, start + size));
  }
  return runs;
};

/**
 * Hours in runs of at most `rowsPerStatement` meter rows, never splitting
 * an hour, so each hour's rows are written by one statement.
 */
const hourRuns = (
  hours: ReadonlyArray<HourWrite>,
): Array<ReadonlyArray<HourWrite>> => {
  const runs: Array<Array<HourWrite>> = [];
  let current: Array<HourWrite> = [];
  let rows = 0;
  for (const hour of hours) {
    const size = Object.keys(hour.meters).length;
    if (current.length > 0 && rows + size > rowsPerStatement) {
      runs.push(current);
      current = [];
      rows = 0;
    }
    current.push(hour);
    rows += size;
  }
  if (current.length > 0) {
    runs.push(current);
  }
  return runs;
};

const millis = DateTime.toEpochMillis;
const millisOrNull = (time: DateTime.Utc | null) =>
  time === null ? null : millis(time);

// ---------------------------------------------------------------------------
// Writes

/** The hours of a run with each meter they count, as new or newer rows. */
export const writeHoursStatement = (
  run: ReadonlyArray<HourWrite>,
  at: DateTime.Utc,
): SQL => {
  const rows = run.flatMap((hour) =>
    Object.entries(hour.meters).flatMap(([meter, quantity]) => {
      const verified = Object.hasOwn(hour.verifiedVersions, meter);
      if (!verified && quantity === 0) return [];
      return [
        [
          hour.environmentId,
          millis(hour.hour),
          meter,
          quantity,
          verified ? hour.verifiedVersions[meter] : hour.version,
          verified,
        ],
      ];
    }),
  );
  return sql`
    INSERT INTO usage_hourly (environment_id, hour, meter, quantity, version, updated_at)
    SELECT r.environment_id, r.hour, r.meter, r.quantity, r.version, ${millis(at)}
    FROM (
      SELECT json_extract(value, '$[0]') AS environment_id,
             json_extract(value, '$[1]') AS hour,
             json_extract(value, '$[2]') AS meter,
             json_extract(value, '$[3]') AS quantity,
             json_extract(value, '$[4]') AS version,
             json_extract(value, '$[5]') AS verified
      FROM json_each(${json(rows)})
    ) AS r
    WHERE r.verified OR NOT EXISTS (
      SELECT 1 FROM usage_hourly AS newer
      WHERE newer.environment_id = r.environment_id
        AND newer.hour = r.hour
        AND newer.version > r.version
    )
    ON CONFLICT (environment_id, hour, meter) DO UPDATE SET
      quantity = excluded.quantity,
      version = excluded.version,
      updated_at = excluded.updated_at
    WHERE excluded.version > usage_hourly.version
  `;
};

/**
 * The rows of each hour of a run that its version did not write (a meter
 * it counted nothing of), advanced to that version unless a newer one
 * is already there. Verified meters are fully handled by the upsert.
 */
export const zeroHoursStatement = (
  run: ReadonlyArray<HourWrite>,
  at: DateTime.Utc,
): SQL => {
  const hours = run.map((hour) => [
    hour.environmentId,
    millis(hour.hour),
    hour.version,
  ]);
  return sql`
    UPDATE usage_hourly SET
      quantity = 0,
      version = w.version, updated_at = ${millis(at)}
    FROM (
      SELECT json_extract(value, '$[0]') AS environment_id,
             json_extract(value, '$[1]') AS hour,
             json_extract(value, '$[2]') AS version
      FROM json_each(${json(hours)})
    ) AS w
    WHERE usage_hourly.environment_id = w.environment_id
      AND usage_hourly.hour = w.hour
      AND usage_hourly.meter NOT IN (SELECT value FROM json_each(${json(verifiedMeters)}))
      AND usage_hourly.version < w.version
      AND NOT EXISTS (
        SELECT 1 FROM usage_hourly AS newer
        WHERE newer.environment_id = w.environment_id
          AND newer.hour = w.hour
          AND newer.version > w.version
      )
  `;
};

/** Each day of a run, recomputed from its hours. */
export const rollUpStatement = (run: ReadonlyArray<DayKey>): SQL => {
  const days = run.map((key) => [key.environmentId, millis(key.day)]);
  return sql`
    INSERT INTO usage_daily (environment_id, day, meter, quantity)
    SELECT h.environment_id, d.day, h.meter, sum(h.quantity)
    FROM (
      SELECT json_extract(value, '$[0]') AS environment_id,
             json_extract(value, '$[1]') AS day
      FROM json_each(${json(days)})
    ) AS d
    CROSS JOIN usage_hourly AS h
    WHERE h.environment_id = d.environment_id
      AND h.hour >= d.day
      AND h.hour < d.day + ${dayMillis}
    GROUP BY h.environment_id, d.day, h.meter
    ON CONFLICT (environment_id, day, meter) DO UPDATE SET
      quantity = excluded.quantity
  `;
};

/** Gives each environment of a run a row, with its workspace if known. */
const attributeStatement = (
  run: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly workspaceId: string | null;
  }>,
): SQL => {
  const owners = run.map((owner) => [owner.environmentId, owner.workspaceId]);
  return sql`
    INSERT INTO usage_environments (environment_id, workspace_id)
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
    FROM json_each(${json(owners)})
    WHERE true
    ON CONFLICT (environment_id) DO UPDATE SET
      workspace_id = coalesce(excluded.workspace_id, usage_environments.workspace_id)
  `;
};

/** What each environment's reports say of it, beside its hours. */
const noteStatement = (run: ReadonlyArray<ReportNote>): SQL => {
  const notes = run.map((note) => [
    note.environmentId,
    millis(note.firstSentAt),
    millis(note.lastSentAt),
    note.storage?.bytes ?? null,
    note.storage === null ? null : millis(note.storage.readAt),
    millisOrNull(note.finalAt),
  ]);
  // A reading replaces the stored one only if it was taken no earlier, so
  // the newest reading is kept whatever order reports arrive in. Every
  // right-hand side reads the row as it was before this statement.
  const newer = sql.raw(
    `excluded.storage_read_at IS NOT NULL AND (usage_environments.storage_read_at IS NULL OR excluded.storage_read_at >= usage_environments.storage_read_at)`,
  );
  return sql`
    INSERT INTO usage_environments
      (environment_id, first_report_at, last_report_at, storage_bytes, storage_read_at, final_report_at)
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
           json_extract(value, '$[2]'), json_extract(value, '$[3]'),
           json_extract(value, '$[4]'), json_extract(value, '$[5]')
    FROM json_each(${json(notes)})
    WHERE true
    ON CONFLICT (environment_id) DO UPDATE SET
      first_report_at = min(coalesce(usage_environments.first_report_at, excluded.first_report_at), excluded.first_report_at),
      last_report_at = max(coalesce(usage_environments.last_report_at, excluded.last_report_at), excluded.last_report_at),
      storage_bytes = CASE WHEN ${newer} THEN excluded.storage_bytes ELSE usage_environments.storage_bytes END,
      storage_read_at = CASE WHEN ${newer} THEN excluded.storage_read_at ELSE usage_environments.storage_read_at END,
      final_report_at = coalesce(min(usage_environments.final_report_at, excluded.final_report_at), usage_environments.final_report_at, excluded.final_report_at)
  `;
};

/** Each day's largest reading, kept if larger than the one stored. */
const storageDaysStatement = (run: ReadonlyArray<StorageDay>): SQL => {
  const days = run.map((day) => [
    day.environmentId,
    millis(day.day),
    day.bytes,
  ]);
  return sql`
    INSERT INTO usage_storage_daily (environment_id, day, storage_bytes)
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
    FROM json_each(${json(days)})
    WHERE true
    ON CONFLICT (environment_id, day) DO UPDATE SET
      storage_bytes = max(usage_storage_daily.storage_bytes, excluded.storage_bytes)
  `;
};

// ---------------------------------------------------------------------------
// Reads

/** The table a range is read from, and its time column. */
const sourceOf = (range: UsageRange) =>
  range.grain === "hour"
    ? { table: sql.raw("usage_hourly"), time: sql.raw("u.hour") }
    : { table: sql.raw("usage_daily"), time: sql.raw("u.day") };

const inRange = (range: UsageRange): SQL => {
  const { time } = sourceOf(range);
  return sql`${time} >= ${range.fromMillis} AND ${time} < ${range.untilMillis}`;
};

/**
 * The rows of a scope over a range, as `u` (the hours or the days) and `e`
 * (the environment's row, which may be missing for `All`), with the
 * conditions to add to.
 *
 * A workspace's rows are reached from its environments (the workspace
 * index, then each environment's own rows by the primary key), named in
 * that order with `CROSS JOIN`, which SQLite never reorders; everyone's
 * from the range.
 */
const scoped = (scope: UsageScope, range: UsageRange): SQL => {
  const { table } = sourceOf(range);
  switch (scope._tag) {
    case "All":
      return sql`FROM ${table} AS u LEFT JOIN usage_environments AS e ON e.environment_id = u.environment_id WHERE ${inRange(range)}`;
    case "Workspace":
      return sql`FROM usage_environments AS e CROSS JOIN ${table} AS u WHERE e.workspace_id = ${scope.workspaceId} AND u.environment_id = e.environment_id AND ${inRange(range)}`;
    case "Unattributed":
      return sql`FROM usage_environments AS e CROSS JOIN ${table} AS u WHERE e.workspace_id IS NULL AND u.environment_id = e.environment_id AND ${inRange(range)}`;
    case "Environment":
      return sql`FROM ${table} AS u LEFT JOIN usage_environments AS e ON e.environment_id = u.environment_id WHERE u.environment_id = ${scope.environmentId} AND ${inRange(range)}`;
  }
};

/** Every meter's total in a scope over a range. */
export const totalsQuery = (scope: UsageScope, range: UsageRange): SQL =>
  sql`SELECT u.meter AS "meter", sum(u.quantity) AS "quantity" ${scoped(scope, range)} GROUP BY u.meter HAVING sum(u.quantity) > 0`;

/** Every meter's total in each step of a range with anything in it. */
export const seriesQuery = (scope: UsageScope, range: UsageRange): SQL => {
  const { time } = sourceOf(range);
  return sql`SELECT ${time} AS "start", u.meter AS "meter", sum(u.quantity) AS "quantity" ${scoped(scope, range)} GROUP BY ${time}, u.meter HAVING sum(u.quantity) > 0 ORDER BY ${time}`;
};

/** How many environments and workspaces counted anything. */
export const activeQuery = (scope: UsageScope, range: UsageRange): SQL =>
  sql`SELECT count(DISTINCT u.environment_id) AS "environments", count(DISTINCT e.workspace_id) AS "workspaces" ${scoped(scope, range)} AND u.quantity > 0`;

/**
 * The first `limit` workspaces by one meter over a range, largest first,
 * from the meter's index, as `ranked` (`key`, `total`): the environments
 * with no workspace, or none known yet, as one group with a null key.
 */
const rankedWorkspaces = (
  range: UsageRange,
  meter: string,
  limit: number,
): SQL => {
  const { table } = sourceOf(range);
  return sql`ranked AS (SELECT e.workspace_id AS key, sum(u.quantity) AS total FROM ${table} AS u LEFT JOIN usage_environments AS e ON e.environment_id = u.environment_id WHERE u.meter = ${meter} AND ${inRange(range)} GROUP BY e.workspace_id HAVING sum(u.quantity) > 0 ORDER BY sum(u.quantity) DESC, e.workspace_id LIMIT ${limit})`;
};

/**
 * Workspaces ranked by a meter, in one statement, so the order and the
 * totals beside it are one read and cannot disagree: one row per ranked
 * workspace, environment and meter with anything counted, in the rank's
 * order (`rank` is the ranked meter's total). Each environment that has a
 * row counted something, which is how a workspace's active environments
 * are counted from it.
 *
 * A named workspace's rows are reached from the workspace index; the
 * unattributed group's, read only when it is ranked, from the range, as
 * its rank was, so hours of an environment the ledger has no row for yet
 * count in both.
 */
export const rankedWorkspacesQuery = (
  range: UsageRange,
  meter: string,
  limit: number,
): SQL => {
  const { table } = sourceOf(range);
  return sql`WITH ${rankedWorkspaces(range, meter, limit)} SELECT r.key AS "key", r.total AS "rank", u.environment_id AS "environmentId", u.meter AS "meter", sum(u.quantity) AS "quantity" FROM ranked AS r CROSS JOIN usage_environments AS e CROSS JOIN ${table} AS u WHERE r.key IS NOT NULL AND e.workspace_id = r.key AND u.environment_id = e.environment_id AND ${inRange(range)} GROUP BY r.key, u.environment_id, u.meter HAVING sum(u.quantity) > 0 UNION ALL SELECT NULL, r.total, u.environment_id, u.meter, sum(u.quantity) FROM ranked AS r CROSS JOIN ${table} AS u LEFT JOIN usage_environments AS e ON e.environment_id = u.environment_id WHERE r.key IS NULL AND e.workspace_id IS NULL AND ${inRange(range)} GROUP BY u.environment_id, u.meter HAVING sum(u.quantity) > 0 ORDER BY "rank" DESC, "key"`;
};

/**
 * Environments ranked by a meter, in one statement, for the reason
 * `rankedWorkspacesQuery` gives: one row per ranked environment and meter
 * with anything counted, with its row in the ledger (null where it has
 * none yet), in the rank's order. The rank is read from the meter's
 * index, each environment's meters by its own key.
 */
export const rankedEnvironmentsQuery = (
  range: UsageRange,
  meter: string,
  limit: number,
): SQL => {
  const { table } = sourceOf(range);
  return sql`WITH ranked AS (SELECT u.environment_id AS key, sum(u.quantity) AS total FROM ${table} AS u WHERE u.meter = ${meter} AND ${inRange(range)} GROUP BY u.environment_id HAVING sum(u.quantity) > 0 ORDER BY sum(u.quantity) DESC, u.environment_id LIMIT ${limit}) SELECT r.key AS "environmentId", e.workspace_id AS "workspaceId", e.storage_bytes AS "storageBytes", e.storage_read_at AS "storageReadAt", e.last_report_at AS "lastReportAt", e.final_report_at AS "finalReportAt", u.meter AS "meter", sum(u.quantity) AS "quantity" FROM ranked AS r CROSS JOIN ${table} AS u LEFT JOIN usage_environments AS e ON e.environment_id = r.key WHERE u.environment_id = r.key AND ${inRange(range)} GROUP BY r.key, u.meter HAVING sum(u.quantity) > 0 ORDER BY r.total DESC, r.key`;
};

/**
 * Which workspaces a read of workspaces covers: the listed ones, from the
 * workspace index, and, apart, the environments with none.
 */
const workspaceCondition = (workspaceIds: ReadonlyArray<string> | null): SQL =>
  workspaceIds === null
    ? sql`e.workspace_id IS NULL`
    : sql`e.workspace_id IN (SELECT value FROM json_each(${json(workspaceIds)}))`;

/** The totals of each meter of some workspaces over a range. */
export const workspaceMetersQuery = (
  range: UsageRange,
  workspaceIds: ReadonlyArray<string> | null,
): SQL => {
  const { table } = sourceOf(range);
  return sql`SELECT e.workspace_id AS "key", u.meter AS "meter", sum(u.quantity) AS "quantity" FROM usage_environments AS e CROSS JOIN ${table} AS u WHERE ${workspaceCondition(workspaceIds)} AND u.environment_id = e.environment_id AND ${inRange(range)} GROUP BY e.workspace_id, u.meter HAVING sum(u.quantity) > 0`;
};

/** How many environments of some workspaces counted anything over a range. */
export const workspaceActiveQuery = (
  range: UsageRange,
  workspaceIds: ReadonlyArray<string> | null,
): SQL => {
  const { table } = sourceOf(range);
  return sql`SELECT e.workspace_id AS "key", count(DISTINCT u.environment_id) AS "count" FROM usage_environments AS e CROSS JOIN ${table} AS u WHERE ${workspaceCondition(workspaceIds)} AND u.environment_id = e.environment_id AND ${inRange(range)} AND u.quantity > 0 GROUP BY e.workspace_id`;
};

/** Which environments a read of environments covers, as a condition on `e`. */
type EnvironmentFilter =
  | { readonly _tag: "InWorkspace"; readonly workspaceId: string | null }
  | {
      readonly _tag: "Listed";
      readonly environmentIds: ReadonlyArray<EnvironmentId>;
    };

const environmentCondition = (filter: EnvironmentFilter): SQL =>
  filter._tag === "Listed"
    ? sql`e.environment_id IN (SELECT value FROM json_each(${json(filter.environmentIds)}))`
    : filter.workspaceId === null
      ? sql`e.workspace_id IS NULL`
      : sql`e.workspace_id = ${filter.workspaceId}`;

/** The rows of some environments. */
export const environmentRowsQuery = (filter: EnvironmentFilter): SQL =>
  sql`SELECT e.environment_id AS "environmentId", e.workspace_id AS "workspaceId", e.storage_bytes AS "storageBytes", e.storage_read_at AS "storageReadAt", e.last_report_at AS "lastReportAt", e.final_report_at AS "finalReportAt" FROM usage_environments AS e WHERE ${environmentCondition(filter)}`;

/** The totals of each meter of some environments over a range. */
export const environmentMetersQuery = (
  range: UsageRange,
  filter: EnvironmentFilter,
): SQL => {
  const { table } = sourceOf(range);
  // Listed environments are read by their identifiers alone: their rows
  // are read after, in a statement of their own (`environmentGroup`).
  return filter._tag === "Listed"
    ? sql`SELECT u.environment_id AS "key", u.meter AS "meter", sum(u.quantity) AS "quantity" FROM (SELECT value AS environment_id FROM json_each(${json(filter.environmentIds)})) AS l CROSS JOIN ${table} AS u WHERE u.environment_id = l.environment_id AND ${inRange(range)} GROUP BY u.environment_id, u.meter HAVING sum(u.quantity) > 0`
    : sql`SELECT u.environment_id AS "key", u.meter AS "meter", sum(u.quantity) AS "quantity" FROM usage_environments AS e CROSS JOIN ${table} AS u WHERE ${environmentCondition(filter)} AND u.environment_id = e.environment_id AND ${inRange(range)} GROUP BY u.environment_id, u.meter HAVING sum(u.quantity) > 0`;
};

/** The environments with the largest newest reading. */
export const largestStorageQuery = (limit: number): SQL =>
  sql`SELECT environment_id AS "environmentId", workspace_id AS "workspaceId", storage_bytes AS "bytes", storage_read_at AS "readAt" FROM usage_environments WHERE storage_bytes IS NOT NULL ORDER BY storage_bytes DESC, environment_id DESC LIMIT ${limit}`;

/** The newest dead letters. */
export const recentDeadLettersQuery = (limit: number): SQL =>
  sql`SELECT id, at, environment_id AS "environmentId", reason, message FROM usage_dead_letters ORDER BY at DESC, id DESC LIMIT ${limit}`;

// ---------------------------------------------------------------------------
// Rows

const MeterRow = Schema.Struct({
  meter: Schema.String,
  quantity: MeterCount,
});
const BucketRow = Schema.Struct({
  start: Schema.DateTimeUtcFromMillis,
  meter: Schema.String,
  quantity: MeterCount,
});
const KeyedMeterRow = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  meter: Schema.String,
  quantity: MeterCount,
});
const KeyedCountRow = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  count: MeterCount,
});
const RankedWorkspaceRow = Schema.Struct({
  key: Schema.NullOr(Schema.String),
  environmentId: Schema.String,
  meter: Schema.String,
  quantity: MeterCount,
});
const ActiveRow = Schema.Struct({
  environments: MeterCount,
  workspaces: MeterCount,
});
const EnvironmentRow = Schema.Struct({
  environmentId: EnvironmentId,
  workspaceId: Schema.NullOr(WorkspaceRef),
  storageBytes: Schema.NullOr(MeterCount),
  storageReadAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  lastReportAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  finalReportAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
});
const StorageRow = Schema.Struct({
  environmentId: EnvironmentId,
  workspaceId: Schema.NullOr(WorkspaceRef),
  bytes: MeterCount,
  readAt: Schema.DateTimeUtcFromMillis,
});
const DeadLetterRow = Schema.Struct({
  id: Schema.NonEmptyString,
  at: Schema.DateTimeUtcFromMillis,
  environmentId: Schema.NullOr(EnvironmentId),
  reason: Schema.String,
  message: Schema.String,
});
const CountRow = Schema.Struct({ count: MeterCount });

const decodeMeters = Schema.decodeUnknownEffect(Schema.Array(MeterRow));
const decodeBuckets = Schema.decodeUnknownEffect(Schema.Array(BucketRow));
const decodeKeyedMeters = Schema.decodeUnknownEffect(
  Schema.Array(KeyedMeterRow),
);
const decodeKeyedCounts = Schema.decodeUnknownEffect(
  Schema.Array(KeyedCountRow),
);
const decodeRankedWorkspaces = Schema.decodeUnknownEffect(
  Schema.Array(RankedWorkspaceRow),
);
const decodeRankedEnvironments = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...EnvironmentRow.fields,
      meter: Schema.String,
      quantity: MeterCount,
    }),
  ),
);
const decodeActive = Schema.decodeUnknownEffect(Schema.Array(ActiveRow));
const decodeEnvironments = Schema.decodeUnknownEffect(
  Schema.Array(EnvironmentRow),
);
const decodeStorage = Schema.decodeUnknownEffect(Schema.Array(StorageRow));
const decodeDeadLetters = Schema.decodeUnknownEffect(
  Schema.Array(DeadLetterRow),
);
const decodeCount = Schema.decodeUnknownEffect(Schema.Array(CountRow));
const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ environmentId: EnvironmentId, workspaceId: WorkspaceRef }),
  ),
);
const decodeIds = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ environmentId: EnvironmentId })),
);

/** Meter rows grouped by their key, as a record of totals each. */
const metersByKey = (
  rows: ReadonlyArray<typeof KeyedMeterRow.Type>,
): Map<string | null, Record<string, number>> => {
  const byKey = new Map<string | null, Record<string, number>>();
  for (const row of rows) {
    const meters = byKey.get(row.key) ?? {};
    meters[row.meter] = row.quantity;
    byKey.set(row.key, meters);
  }
  return byKey;
};

export const layer = Layer.effect(
  LedgerRepository,
  Effect.gen(function* () {
    const db = yield* UsageDatabase;

    /** Runs one statement per run of `items`, in order. */
    const runEach = <A>(
      runs: ReadonlyArray<ReadonlyArray<A>>,
      statement: (run: ReadonlyArray<A>) => SQL,
    ) =>
      Effect.forEach(runs, (run) => db.run(statement(run)), {
        discard: true,
      });

    const owners = Effect.fn("LedgerRepository.owners")(function* (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) {
      const found = new Map<EnvironmentId, WorkspaceRef>();
      for (const run of runsOf([...new Set(environmentIds)])) {
        const rows = yield* decodeOwners(
          yield* db.all(
            sql`SELECT e.environment_id AS "environmentId", e.workspace_id AS "workspaceId" FROM json_each(${json(run)}) AS l CROSS JOIN usage_environments AS e WHERE e.environment_id = l.value AND e.workspace_id IS NOT NULL`,
          ),
        );
        for (const row of rows) {
          found.set(row.environmentId, row.workspaceId);
        }
      }
      return found;
    }, failAs("LedgerRepository.owners"));

    const unattributed = Effect.fn("LedgerRepository.unattributed")(function* (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) {
      const found: Array<EnvironmentId> = [];
      for (const run of runsOf(environmentIds)) {
        const rows = yield* db.all(
          sql`SELECT l.value AS "environmentId" FROM json_each(${json(run)}) AS l WHERE NOT EXISTS (SELECT 1 FROM usage_environments AS e WHERE e.environment_id = l.value AND e.workspace_id IS NOT NULL)`,
        );
        const decoded = yield* decodeIds(rows);
        found.push(...decoded.map((row) => row.environmentId));
      }
      return found;
    }, failAs("LedgerRepository.unattributed"));

    const attribute = Effect.fn("LedgerRepository.attribute")(function* (
      owners: ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly workspaceId: string | null;
      }>,
    ) {
      yield* runEach(runsOf(owners), attributeStatement);
    }, failAs("LedgerRepository.attribute"));

    const writeHours = Effect.fn("LedgerRepository.writeHours")(function* (
      hours: ReadonlyArray<HourWrite>,
      at: DateTime.Utc,
    ) {
      for (const run of hourRuns(hours)) {
        yield* db.run(writeHoursStatement(run, at));
        yield* db.run(zeroHoursStatement(run, at));
      }
    }, failAs("LedgerRepository.writeHours"));

    const rollUp = Effect.fn("LedgerRepository.rollUp")(function* (
      days: ReadonlyArray<DayKey>,
    ) {
      yield* runEach(runsOf(days), rollUpStatement);
    }, failAs("LedgerRepository.rollUp"));

    const note = Effect.fn("LedgerRepository.note")(function* (
      notes: ReadonlyArray<ReportNote>,
      storageDays: ReadonlyArray<StorageDay>,
    ) {
      yield* runEach(runsOf(notes), noteStatement);
      yield* runEach(runsOf(storageDays), storageDaysStatement);
    }, failAs("LedgerRepository.note"));

    const addDeadLetter = Effect.fn("LedgerRepository.addDeadLetter")(
      function* (letter: DeadLetter) {
        yield* db
          .insert(usageDeadLetters)
          .values({
            id: letter.id,
            at: millis(letter.at),
            environmentId: letter.environmentId,
            reason: letter.reason,
            message: letter.message,
          })
          .onConflictDoNothing();
      },
      failAs("LedgerRepository.addDeadLetter"),
    );

    const totals = Effect.fn("LedgerRepository.totals")(function* (
      scope: UsageScope,
      range: UsageRange,
    ) {
      const rows = yield* decodeMeters(
        yield* db.all(totalsQuery(scope, range)),
      );
      const meters: MeterTotals = Object.fromEntries(
        rows.map((row) => [row.meter, row.quantity]),
      );
      return meters;
    }, failAs("LedgerRepository.totals"));

    const series = Effect.fn("LedgerRepository.series")(function* (
      scope: UsageScope,
      range: UsageRange,
    ) {
      const rows = yield* decodeBuckets(
        yield* db.all(seriesQuery(scope, range)),
      );
      const byStart = new Map<number, Record<string, number>>();
      for (const row of rows) {
        const start = millis(row.start);
        const meters = byStart.get(start) ?? {};
        meters[row.meter] = row.quantity;
        byStart.set(start, meters);
      }
      return [...byStart.entries()].map(
        ([start, meters]) =>
          new UsageBucket({ start: DateTime.makeUnsafe(start), meters }),
      );
    }, failAs("LedgerRepository.series"));

    /** Some workspaces' meters and active environments, by workspace. */
    const workspaceGroups = Effect.fnUntraced(function* (
      range: UsageRange,
      workspaceIds: ReadonlyArray<string> | null,
    ) {
      const meters = metersByKey(
        yield* decodeKeyedMeters(
          yield* db.all(workspaceMetersQuery(range, workspaceIds)),
        ),
      );
      const active = new Map(
        (yield* decodeKeyedCounts(
          yield* db.all(workspaceActiveQuery(range, workspaceIds)),
        )).map((row) => [row.key, row.count]),
      );
      return [...meters.keys()].map(
        (workspaceId) =>
          new WorkspaceUsage({
            workspaceId,
            meters: meters.get(workspaceId) ?? {},
            activeEnvironments: active.get(workspaceId) ?? 0,
          }),
      );
    });

    const workspaces = Effect.fn("LedgerRepository.workspaces")(function* (
      range: UsageRange,
      selection: WorkspaceSelection,
    ) {
      if (selection._tag === "Listed") {
        return selection.workspaceIds.length === 0
          ? []
          : yield* workspaceGroups(range, selection.workspaceIds);
      }
      const rows = yield* decodeRankedWorkspaces(
        yield* db.all(
          rankedWorkspacesQuery(range, selection.meter, selection.limit),
        ),
      );
      // In the rank's order: a workspace's rows come together.
      const byKey = new Map<
        string | null,
        { meters: Record<string, number>; active: Set<string> }
      >();
      for (const row of rows) {
        const entry = byKey.get(row.key) ?? { meters: {}, active: new Set() };
        entry.meters[row.meter] = (entry.meters[row.meter] ?? 0) + row.quantity;
        entry.active.add(row.environmentId);
        byKey.set(row.key, entry);
      }
      return [...byKey.entries()].map(
        ([workspaceId, entry]) =>
          new WorkspaceUsage({
            workspaceId,
            meters: entry.meters,
            activeEnvironments: entry.active.size,
          }),
      );
    }, failAs("LedgerRepository.workspaces"));

    /** Some environments, with their meters over a range. */
    const environmentGroup = Effect.fnUntraced(function* (
      range: UsageRange,
      filter: EnvironmentFilter,
    ) {
      // Two statements, and D1 holds no transaction, so a batch can land
      // between them. The hours are read first: a batch gives an
      // environment its row (and its workspace) before it writes any of
      // its hours (`Ledger.record`), so every environment whose hours the
      // first statement saw has its row by the second. Read the other way
      // round, an environment's first batch landing between them showed
      // its hours as nobody's.
      const meters = metersByKey(
        yield* decodeKeyedMeters(
          yield* db.all(environmentMetersQuery(range, filter)),
        ),
      );
      const rows = yield* decodeEnvironments(
        yield* db.all(environmentRowsQuery(filter)),
      );
      return rows.map(
        (row) =>
          new EnvironmentUsage({
            ...row,
            meters: meters.get(row.environmentId) ?? {},
          }),
      );
    });

    const environments = Effect.fn("LedgerRepository.environments")(function* (
      range: UsageRange,
      selection: EnvironmentSelection,
    ) {
      switch (selection._tag) {
        case "InWorkspace":
          return yield* environmentGroup(range, selection);
        case "Listed":
          return selection.environmentIds.length === 0
            ? []
            : yield* environmentGroup(range, selection);
        case "Ranked": {
          const rows = yield* decodeRankedEnvironments(
            yield* db.all(
              rankedEnvironmentsQuery(range, selection.meter, selection.limit),
            ),
          );
          // In the rank's order: an environment's rows come together.
          const byId = new Map<EnvironmentId, EnvironmentUsage>();
          for (const { meter, quantity, ...row } of rows) {
            const meters = { ...byId.get(row.environmentId)?.meters };
            meters[meter] = quantity;
            byId.set(
              row.environmentId,
              new EnvironmentUsage({ ...row, meters }),
            );
          }
          return [...byId.values()];
        }
      }
    }, failAs("LedgerRepository.environments"));

    const active = Effect.fn("LedgerRepository.active")(function* (
      scope: UsageScope,
      range: UsageRange,
    ) {
      const [row] = yield* decodeActive(
        yield* db.all(activeQuery(scope, range)),
      );
      return new ActiveCounts(row ?? { environments: 0, workspaces: 0 });
    }, failAs("LedgerRepository.active"));

    const largestStorage = Effect.fn("LedgerRepository.largestStorage")(
      function* (limit: number) {
        const rows = yield* decodeStorage(
          yield* db.all(largestStorageQuery(limit)),
        );
        return rows.map((row) => new EnvironmentStorage(row));
      },
      failAs("LedgerRepository.largestStorage"),
    );

    const deadLetters = Effect.fn("LedgerRepository.deadLetters")(function* (
      limit: number,
    ) {
      const [count] = yield* decodeCount(
        yield* db.all(sql`SELECT count(*) AS "count" FROM usage_dead_letters`),
      );
      const recent = yield* decodeDeadLetters(
        yield* db.all(recentDeadLettersQuery(limit)),
      );
      return new DeadLetters({
        total: count?.count ?? 0,
        recent: recent.map((row) => new DeadLetter(row)),
      });
    }, failAs("LedgerRepository.deadLetters"));

    return LedgerRepository.of({
      owners,
      unattributed,
      attribute,
      writeHours,
      rollUp,
      note,
      addDeadLetter,
      totals,
      series,
      workspaces,
      environments,
      active,
      largestStorage,
      deadLetters,
    });
  }),
);
