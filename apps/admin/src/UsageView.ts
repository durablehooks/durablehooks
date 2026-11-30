/**
 * What an operator is shown of the usage ledger, built from what
 * `UsageReads` answers, as `OperatorView.ts` builds what an operator is
 * shown of an environment's object.
 *
 * Each function copies the fields `AdminApi` lists into the admin
 * contract's own Schema, field by field: counts by meter name and times,
 * nothing else. A field the usage context gains later stays out of the
 * control plane until it is named here.
 */
import {
  OperatorEnvironmentUsage,
  OperatorStorageReading,
  OperatorUsageStep,
} from "@durablehooks/api/AdminApi";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import type { MeterTotals } from "@durablehooks/usage/domain/Meter";
import type { UsageBucket } from "@durablehooks/usage/domain/UsageBucket";
import type { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";

/** A copy of a record of counts by meter name. */
const meters = (from: MeterTotals): Record<string, number> => ({ ...from });

export const step = (from: UsageBucket): OperatorUsageStep =>
  new OperatorUsageStep({ start: from.start, meters: meters(from.meters) });

/** One environment over a window: its row and meters, and its series. */
export const environment = (from: {
  readonly window: UsageWindow;
  readonly range: UsageRange;
  readonly usage: EnvironmentUsage;
  readonly series: ReadonlyArray<UsageBucket>;
}): OperatorEnvironmentUsage =>
  new OperatorEnvironmentUsage({
    environmentId: from.usage.environmentId,
    workspaceId:
      from.usage.workspaceId === null
        ? null
        : WorkspaceId.make(from.usage.workspaceId),
    window: from.window,
    grain: from.range.grain,
    from: from.range.from,
    until: from.range.until,
    totals: meters(from.usage.meters),
    series: from.series.map(step),
    storage:
      from.usage.storageBytes === null || from.usage.storageReadAt === null
        ? null
        : new OperatorStorageReading({
            bytes: from.usage.storageBytes,
            readAt: from.usage.storageReadAt,
          }),
    lastReportAt: from.usage.lastReportAt,
    finalReportAt: from.usage.finalReportAt,
  });
