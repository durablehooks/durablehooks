/** Workspace cohorts from the current directory and verified ledger events.
 * Only the aggregate crosses the operator API boundary. */
import { OperatorGrowth } from "@durablehooks/api/AdminApi";
import { Catalog } from "@durablehooks/billing/domain/Plan";
import type { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import type { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as Reads from "@durablehooks/d1/GrowthReads";
import { DateTime, Effect } from "effect";

const hour = 3600000;
const day = 24 * hour;
const midnight = (ms: number) => Math.floor(ms / day) * day;

export const summarize = (
  now: number,
  directory: Reads.Directory,
  activity: Reads.Activity,
  exclusionsConfigured: boolean,
  platformBillable: number | null = null,
) => {
  const from = midnight(now) - 89 * day;
  const workspaces = [
    ...new Map(directory.map((r) => [r.workspace, r])).values(),
  ];
  const cohort = new Map(
    workspaces
      .filter(
        (r) =>
          DateTime.toEpochMillis(r.created) >= from &&
          DateTime.toEpochMillis(r.created) <= now,
      )
      .map((r) => [r.workspace, r]),
  );
  const day7 = { returned: 0, mature: 0 };
  const day30 = { returned: 0, mature: 0 };
  const hours: number[] = [];
  let received = 0;
  let recovered = 0;
  for (const row of activity) {
    const signup = cohort.get(row.workspace);
    if (!signup || row.receipt === null) continue;
    received++;
    if (row.activation === null || row.activation < row.receipt) continue;
    recovered += row.recovered;
    hours.push(
      Math.floor(row.activation / hour) -
        Math.floor(DateTime.toEpochMillis(signup.created) / hour),
    );
    // A return on the target UTC day is provisional until that day closes.
    if (midnight(row.activation) + 8 * day <= now) {
      day7.mature++;
      day7.returned += row.d7;
    }
    if (midnight(row.activation) + 31 * day <= now) {
      day30.mature++;
      day30.returned += row.d30;
    }
  }
  hours.sort((a, b) => a - b);
  const mid = Math.floor(hours.length / 2);
  const paid = workspaces.flatMap((r) =>
    r.paid === null ? [] : [Catalog.standard[r.paid].monthlyCents],
  );
  return new OperatorGrowth({
    asOf: DateTime.makeUnsafe(now),
    from: DateTime.makeUnsafe(from),
    newWorkspaces: cohort.size,
    received,
    activated: hours.length,
    medianHours:
      hours.length === 0
        ? null
        : (hours[mid]! + hours[Math.floor((hours.length - 1) / 2)]!) / 2,
    day7,
    day30,
    recovered,
    converted: [...cohort.values()].filter((r) => r.converted === 1).length,
    activePaid: paid.length,
    mrrCents: paid.reduce((sum, n) => sum + n, 0),
    exclusionsConfigured,
    platformBillable,
  });
};

export const read = Effect.fn("Growth.read")(function* (
  control: ControlDatabase["Service"],
  usage: UsageDatabase["Service"],
  operators: readonly string[],
  excluded: readonly string[],
) {
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const from = midnight(now) - 89 * day;
  const exclusions = yield* Reads.exclusions(control, usage, excluded);
  const directory = yield* Reads.directory(
    control,
    now,
    operators,
    exclusions.workspaces,
  );
  const activity = yield* Reads.activity(
    usage,
    directory.filter((r) => DateTime.toEpochMillis(r.created) >= from),
    from,
    now,
  );
  const units = yield* Reads.billable(
    usage,
    midnight(now) - 30 * day,
    midnight(now),
  );
  return summarize(now, directory, activity, exclusions.complete, units);
});
