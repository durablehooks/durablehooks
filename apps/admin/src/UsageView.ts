/**
 * What an operator is shown of the usage ledger, built from what
 * `UsageReads` answers, as `OperatorView.ts` builds what an operator is
 * shown of an environment's object.
 *
 * Each function copies the fields `AdminApi` lists into the admin
 * contract's own Schema, field by field: counts by meter name, identifiers,
 * times, and the names and slugs an operator already sees in the
 * directory: nothing else. A field the usage or tenancy context gains
 * later stays out of the control plane until it is named here. A report
 * that could not be recorded is shown without the message it carried.
 *
 * The ledger knows workspaces and environments only by identifier. Their
 * names come from the directory (`TenantDirectory.lookUp`), which may no
 * longer have them: then the name is `null`, and the usage is still shown.
 * The two contexts are joined here, in the app, as they may only be.
 */
import {
  OperatorActiveCounts,
  OperatorDeadLetter,
  OperatorDeadLetters,
  OperatorDirectorySizes,
  OperatorEnvironmentUsage,
  OperatorStorage,
  OperatorStorageEntry,
  OperatorStorageReading,
  OperatorUsageOverview,
  OperatorUsageStep,
  OperatorWorkspaceEnvironmentUsage,
  OperatorWorkspacesUsage,
  OperatorWorkspaceUsage,
  OperatorWorkspaceUsageDetail,
} from "@durablehooks/api/AdminApi";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PeopleCount } from "@durablehooks/tenancy/application/People";
import type {
  DirectoryLookup,
  DirectorySizes,
} from "@durablehooks/tenancy/application/TenantDirectory";
import type { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { ActiveCounts } from "@durablehooks/usage/domain/ActiveCounts";
import type { DeadLetters } from "@durablehooks/usage/domain/DeadLetter";
import type { EnvironmentStorage } from "@durablehooks/usage/domain/EnvironmentStorage";
import type { EnvironmentUsage } from "@durablehooks/usage/domain/EnvironmentUsage";
import type { MeterTotals } from "@durablehooks/usage/domain/Meter";
import type { UsageBucket } from "@durablehooks/usage/domain/UsageBucket";
import type { UsageRange } from "@durablehooks/usage/domain/UsageRange";
import type { WorkspaceRef } from "@durablehooks/usage/domain/UsageScope";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import type { WorkspaceUsage } from "@durablehooks/usage/domain/WorkspaceUsage";

/** A copy of a record of counts by meter name. */
const meters = (from: MeterTotals): Record<string, number> => ({ ...from });

// A report can land between two ledger reads. Sum the buckets we show
// so the current total and its series always describe the same snapshot.
const totalsOf = (
  series: ReadonlyArray<UsageBucket>,
): Record<string, number> => {
  const totals = new Map<string, number>();
  for (const bucket of series) {
    for (const [meter, count] of Object.entries(bucket.meters)) {
      totals.set(meter, (totals.get(meter) ?? 0) + count);
    }
  }
  return Object.fromEntries(totals);
};

/** A workspace as the ledger stores it, as the contract names one. */
const workspaceIdOf = (from: WorkspaceRef | null): WorkspaceId | null =>
  from === null ? null : WorkspaceId.make(from);

/** The window a read covers, as each answer carries it. */
const windowOf = (window: UsageWindow, range: UsageRange) => ({
  window,
  grain: range.grain,
  from: range.from,
  until: range.until,
});

/**
 * What the directory still has of the workspaces and environments the
 * ledger named, by identifier: their names and slugs, and nothing else.
 */
export interface Names {
  readonly workspace: (id: WorkspaceRef | null) => string | null;
  readonly environment: (
    id: EnvironmentId,
  ) => { readonly name: string; readonly slug: EnvironmentSlug } | null;
}

/** The names a directory lookup found; anything it did not find is `null`. */
export const namesOf = (lookup: DirectoryLookup): Names => {
  const workspaces = new Map<string, string>(
    lookup.workspaces.map((workspace) => [workspace.id, workspace.name]),
  );
  const environments = new Map<
    string,
    { readonly name: string; readonly slug: EnvironmentSlug }
  >(
    lookup.environments.map((environment) => [
      environment.id,
      { name: environment.name, slug: environment.slug },
    ]),
  );
  return {
    workspace: (id) => (id === null ? null : (workspaces.get(id) ?? null)),
    environment: (id) => environments.get(id) ?? null,
  };
};

/** No names: what a read that asks the directory nothing is drawn with. */
export const noNames: Names = {
  workspace: () => null,
  environment: () => null,
};

export const step = (from: UsageBucket): OperatorUsageStep =>
  new OperatorUsageStep({ start: from.start, meters: meters(from.meters) });

const reading = (from: {
  readonly storageBytes: number | null;
  readonly storageReadAt: OperatorStorageReading["readAt"] | null;
}): OperatorStorageReading | null =>
  from.storageBytes === null || from.storageReadAt === null
    ? null
    : new OperatorStorageReading({
        bytes: from.storageBytes,
        readAt: from.storageReadAt,
      });

/** One environment over a window: its row and meters, and its series. */
export const environment = (from: {
  readonly window: UsageWindow;
  readonly range: UsageRange;
  readonly usage: EnvironmentUsage;
  readonly previousTotals: MeterTotals;
  readonly series: ReadonlyArray<UsageBucket>;
}): OperatorEnvironmentUsage =>
  new OperatorEnvironmentUsage({
    environmentId: from.usage.environmentId,
    workspaceId: workspaceIdOf(from.usage.workspaceId),
    ...windowOf(from.window, from.range),
    totals: totalsOf(from.series),
    previousTotals: meters(from.previousTotals),
    series: from.series.map(step),
    storage: reading(from.usage),
    lastReportAt: from.usage.lastReportAt,
    finalReportAt: from.usage.finalReportAt,
  });

/** A workspace's meters and active environments, with its name. */
export const workspace = (
  from: WorkspaceUsage,
  names: Names,
): OperatorWorkspaceUsage =>
  new OperatorWorkspaceUsage({
    workspaceId: workspaceIdOf(from.workspaceId),
    name: names.workspace(from.workspaceId),
    meters: meters(from.meters),
    activeEnvironments: from.activeEnvironments,
  });

/** Several workspaces over one window, in the order the ledger gave. */
export const workspaces = (from: {
  readonly window: UsageWindow;
  readonly range: UsageRange;
  readonly workspaces: ReadonlyArray<WorkspaceUsage>;
  readonly names: Names;
}): OperatorWorkspacesUsage =>
  new OperatorWorkspacesUsage({
    ...windowOf(from.window, from.range),
    workspaces: from.workspaces.map((row) => workspace(row, from.names)),
  });

export const storageEntry = (
  from: EnvironmentStorage,
  names: Names,
): OperatorStorageEntry => {
  const named = names.environment(from.environmentId);
  return new OperatorStorageEntry({
    environmentId: from.environmentId,
    workspaceId: workspaceIdOf(from.workspaceId),
    name: named?.name ?? null,
    slug: named?.slug ?? null,
    workspaceName: names.workspace(from.workspaceId),
    bytes: from.bytes,
    readAt: from.readAt,
  });
};

/** Reports that could not be recorded, without what they carried. */
export const deadLetters = (from: DeadLetters): OperatorDeadLetters =>
  new OperatorDeadLetters({
    total: from.total,
    recent: from.recent.map(
      (letter) =>
        new OperatorDeadLetter({
          id: letter.id,
          at: letter.at,
          environmentId: letter.environmentId,
          reason: letter.reason,
        }),
    ),
  });

export const active = (from: ActiveCounts): OperatorActiveCounts =>
  new OperatorActiveCounts({
    environments: from.environments,
    workspaces: from.workspaces,
  });

export const directorySizes = (from: {
  readonly directory: DirectorySizes;
  readonly people: PeopleCount;
}): OperatorDirectorySizes =>
  new OperatorDirectorySizes({
    workspaces: from.directory.workspaces,
    workspacesCreated: from.directory.workspacesCreated,
    people: from.people.people,
    peopleCreated: from.people.created,
    environments: from.directory.environments,
    suspendedEnvironments: from.directory.suspendedEnvironments,
  });

/** Every tenant at once over a window. */
export const overview = (from: {
  readonly window: UsageWindow;
  readonly range: UsageRange;
  readonly previousTotals: MeterTotals;
  readonly series: ReadonlyArray<UsageBucket>;
  readonly active: ActiveCounts;
  readonly directory: DirectorySizes;
  readonly people: PeopleCount;
  readonly busiest: ReadonlyArray<WorkspaceUsage>;
  readonly failing: ReadonlyArray<WorkspaceUsage>;
  readonly storageLimitBytes: number;
  readonly largestStorage: ReadonlyArray<EnvironmentStorage>;
  readonly deadLetters: DeadLetters;
  readonly names: Names;
}): OperatorUsageOverview =>
  new OperatorUsageOverview({
    ...windowOf(from.window, from.range),
    totals: totalsOf(from.series),
    previousTotals: meters(from.previousTotals),
    series: from.series.map(step),
    active: active(from.active),
    directory: directorySizes(from),
    busiest: from.busiest.map((row) => workspace(row, from.names)),
    failing: from.failing.map((row) => workspace(row, from.names)),
    storage: new OperatorStorage({
      limitBytes: from.storageLimitBytes,
      largest: from.largestStorage.map((entry) =>
        storageEntry(entry, from.names),
      ),
    }),
    deadLetters: deadLetters(from.deadLetters),
  });

/** One of a workspace's environments, with its name where it is known. */
export const workspaceEnvironment = (
  from: EnvironmentUsage,
  names: Names,
): OperatorWorkspaceEnvironmentUsage => {
  const named = names.environment(from.environmentId);
  return new OperatorWorkspaceEnvironmentUsage({
    environmentId: from.environmentId,
    name: named?.name ?? null,
    slug: named?.slug ?? null,
    meters: meters(from.meters),
    storage: reading(from),
    lastReportAt: from.lastReportAt,
    finalReportAt: from.finalReportAt,
  });
};

/** One workspace over a window, with each of its environments. */
export const workspaceDetail = (from: {
  readonly workspaceId: WorkspaceId;
  readonly window: UsageWindow;
  readonly range: UsageRange;
  readonly previousTotals: MeterTotals;
  readonly series: ReadonlyArray<UsageBucket>;
  readonly environments: ReadonlyArray<EnvironmentUsage>;
  readonly names: Names;
}): OperatorWorkspaceUsageDetail =>
  new OperatorWorkspaceUsageDetail({
    workspaceId: from.workspaceId,
    name: from.names.workspace(from.workspaceId),
    ...windowOf(from.window, from.range),
    totals: totalsOf(from.series),
    previousTotals: meters(from.previousTotals),
    series: from.series.map(step),
    environments: from.environments.map((row) =>
      workspaceEnvironment(row, from.names),
    ),
  });
