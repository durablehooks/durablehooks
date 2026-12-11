/**
 * The questions the ledger answers, for the control plane now and for
 * billing and a tenant's Usage screen later (docs/usage.md, section 4).
 *
 * They are general on purpose, not one per screen, because the screens
 * and billing will change: each takes a range (`UsageRange`, on hour or
 * day boundaries, which also says whether it is read from the hours or the
 * days) and, where it can, a scope (everyone, a workspace, the
 * environments with none, one environment), and answers meters as a
 * record by name, whatever names the ledger holds.
 *
 * Everything here reads the ledger, which is minutes behind the objects
 * and has no deliveries: an environment's live counts still come from its
 * object.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  type Option,
} from "effect";
import type { ActiveCounts } from "../domain/ActiveCounts.ts";
import type { DeadLetters } from "../domain/DeadLetter.ts";
import type { EnvironmentSelection } from "../domain/EnvironmentSelection.ts";
import type { EnvironmentStorage } from "../domain/EnvironmentStorage.ts";
import { EnvironmentUsage } from "../domain/EnvironmentUsage.ts";
import type { MeterTotals } from "../domain/Meter.ts";
import { UsageBucket } from "../domain/UsageBucket.ts";
import type { UsageRange } from "../domain/UsageRange.ts";
import type { UsageScope, WorkspaceRef } from "../domain/UsageScope.ts";
import type { WorkspaceSelection } from "../domain/WorkspaceSelection.ts";
import { WorkspaceUsage } from "../domain/WorkspaceUsage.ts";
import { LedgerRepository } from "./LedgerRepository.ts";

export class UsageReads extends Context.Service<
  UsageReads,
  {
    /**
     * The workspace the ledger holds for each of some environments, as it
     * attributed them when they reported; an environment it holds none
     * for (sign-in off, not attributed yet, or never heard of) is left
     * out. What the meter Worker groups a batch's environments by to
     * work out their terms.
     */
    readonly ownersOf: (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<
      ReadonlyMap<EnvironmentId, WorkspaceRef>,
      PersistenceError
    >;

    /** The total of each meter in a scope over a range. */
    readonly totals: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<MeterTotals, PersistenceError>;

    /**
     * A scope's totals for every step of a range (an hour or a day, as the
     * range's grain says), oldest first. A step with nothing in it is
     * there, with no meters.
     */
    readonly series: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<ReadonlyArray<UsageBucket>, PersistenceError>;

    /**
     * Workspaces' totals over a range, each with how many of its
     * environments counted anything. Ranked: the first `limit` by the
     * meter, largest first, then by workspace, the environments with no
     * workspace as one group with a null workspace; only those with any of
     * that meter. Listed: one for each workspace given, in that order,
     * empty where it counted nothing.
     */
    readonly workspaces: (
      range: UsageRange,
      selection: WorkspaceSelection,
    ) => Effect.Effect<ReadonlyArray<WorkspaceUsage>, PersistenceError>;

    /**
     * Environments' totals over a range, with their workspace, newest
     * storage reading and last report. In a workspace: every environment
     * the ledger holds for it, by identifier. Listed: one for each given,
     * in that order, empty where the ledger has never heard of it. Ranked:
     * the first `limit` by the meter, largest first, across every tenant;
     * only those with any of that meter.
     */
    readonly environments: (
      range: UsageRange,
      selection: EnvironmentSelection,
    ) => Effect.Effect<ReadonlyArray<EnvironmentUsage>, PersistenceError>;

    /**
     * One environment's totals over a range, with its workspace, newest
     * storage reading and reports, as `environments` answers a listed
     * one; `None` only when the ledger has never heard of it. A deleted
     * environment is still heard of: its usage stays.
     */
    readonly environment: (
      environmentId: EnvironmentId,
      range: UsageRange,
    ) => Effect.Effect<Option.Option<EnvironmentUsage>, PersistenceError>;

    /** How many environments and workspaces counted anything in a scope over a range. */
    readonly active: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<ActiveCounts, PersistenceError>;

    /** The environments with the largest newest storage reading, largest first. */
    readonly largestStorage: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<EnvironmentStorage>, PersistenceError>;

    /** The newest reports that could not be recorded, and how many there are. */
    readonly deadLetters: (
      limit: number,
    ) => Effect.Effect<DeadLetters, PersistenceError>;
  }
>()("@durablehooks/usage/application/UsageReads") {
  static readonly layer = Layer.effect(
    UsageReads,
    Effect.gen(function* () {
      const repository = yield* LedgerRepository;

      const series = Effect.fn("UsageReads.series")(function* (
        scope: UsageScope,
        range: UsageRange,
      ) {
        const found = new Map(
          (yield* repository.series(scope, range)).map((bucket) => [
            DateTime.toEpochMillis(bucket.start),
            bucket,
          ]),
        );
        return range.buckets.map(
          (start) =>
            found.get(DateTime.toEpochMillis(start)) ??
            new UsageBucket({ start, meters: {} }),
        );
      });

      const workspaces = Effect.fn("UsageReads.workspaces")(function* (
        range: UsageRange,
        selection: WorkspaceSelection,
      ) {
        const found = yield* repository.workspaces(range, selection);
        if (selection._tag === "Ranked") {
          return found;
        }
        const byId = new Map(found.map((entry) => [entry.workspaceId, entry]));
        return selection.workspaceIds.map(
          (workspaceId) =>
            byId.get(workspaceId) ??
            new WorkspaceUsage({
              workspaceId,
              meters: {},
              activeEnvironments: 0,
            }),
        );
      });

      const environments = Effect.fn("UsageReads.environments")(function* (
        range: UsageRange,
        selection: EnvironmentSelection,
      ) {
        const found = yield* repository.environments(range, selection);
        switch (selection._tag) {
          case "Ranked":
            return found;
          case "InWorkspace":
            return [...found].sort((a, b) =>
              a.environmentId < b.environmentId ? -1 : 1,
            );
          case "Listed": {
            const byId = new Map(
              found.map((entry) => [entry.environmentId, entry]),
            );
            return selection.environmentIds.map(
              (environmentId) =>
                byId.get(environmentId) ??
                new EnvironmentUsage({
                  environmentId,
                  workspaceId: null,
                  meters: {},
                  storageBytes: null,
                  storageReadAt: null,
                  lastReportAt: null,
                  finalReportAt: null,
                }),
            );
          }
        }
      });

      const environment = Effect.fn("UsageReads.environment")(function* (
        environmentId: EnvironmentId,
        range: UsageRange,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": environmentId,
        });
        // The repository answers a listed environment only if it has its
        // row or any of its hours: never one it has not heard of.
        return Arr.head(
          yield* repository.environments(range, {
            _tag: "Listed",
            environmentIds: [environmentId],
          }),
        );
      });

      return UsageReads.of({
        ownersOf: Effect.fn("UsageReads.ownersOf")(function* (environmentIds) {
          yield* Effect.annotateCurrentSpan(
            "durablehooks.usage.environments",
            environmentIds.length,
          );
          return environmentIds.length === 0
            ? new Map<EnvironmentId, WorkspaceRef>()
            : yield* repository.owners(environmentIds);
        }),
        totals: Effect.fn("UsageReads.totals")(function* (scope, range) {
          return yield* repository.totals(scope, range);
        }),
        series,
        workspaces,
        environments,
        environment,
        active: Effect.fn("UsageReads.active")(function* (scope, range) {
          return yield* repository.active(scope, range);
        }),
        largestStorage: Effect.fn("UsageReads.largestStorage")(
          function* (limit) {
            return yield* repository.largestStorage(limit);
          },
        ),
        deadLetters: Effect.fn("UsageReads.deadLetters")(function* (limit) {
          return yield* repository.deadLetters(limit);
        }),
      });
    }),
  );
}
