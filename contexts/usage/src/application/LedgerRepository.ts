/**
 * The port to the ledger's store: the writes `Ledger.record` makes, in
 * its order, and the questions `UsageReads` asks.
 *
 * The store holds no transaction (it is D1), so every write is harmless to
 * repeat, alone or after any of the others: a batch delivered twice, or
 * stopped part-way and delivered again, ends in the same state.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { ActiveCounts } from "../domain/ActiveCounts.ts";
import type { DeadLetter, DeadLetters } from "../domain/DeadLetter.ts";
import type { EnvironmentSelection } from "../domain/EnvironmentSelection.ts";
import type { EnvironmentStorage } from "../domain/EnvironmentStorage.ts";
import type { EnvironmentUsage } from "../domain/EnvironmentUsage.ts";
import type {
  DayKey,
  HourWrite,
  ReportNote,
  StorageDay,
} from "../domain/LedgerBatch.ts";
import type { MeterTotals } from "../domain/Meter.ts";
import type { UsageBucket } from "../domain/UsageBucket.ts";
import type { UsageRange } from "../domain/UsageRange.ts";
import type { UsageScope, WorkspaceRef } from "../domain/UsageScope.ts";
import type { WorkspaceSelection } from "../domain/WorkspaceSelection.ts";
import type { WorkspaceUsage } from "../domain/WorkspaceUsage.ts";

export class LedgerRepository extends Context.Service<
  LedgerRepository,
  {
    /** The workspace the ledger holds for each of these that has one. */
    readonly owners: (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<
      ReadonlyMap<EnvironmentId, WorkspaceRef>,
      PersistenceError
    >;

    /** Of these environments, those with no row, or a row with no workspace. */
    readonly unattributed: (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<ReadonlyArray<EnvironmentId>, PersistenceError>;

    /**
     * Gives each environment a row, with its workspace where it has one. A
     * workspace stored is never replaced by null.
     */
    readonly attribute: (
      owners: ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly workspaceId: WorkspaceRef | null;
      }>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Writes each hour's totals, newest version wins: an hour is replaced
     * only by a higher version than the one stored, and a meter it no
     * longer names is set to zero. Verified counters instead keep
     * their newest explicit reading, including its version and any zero.
     */
    readonly writeHours: (
      hours: ReadonlyArray<HourWrite>,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;

    /** Recomputes each day's totals from its hours. */
    readonly rollUp: (
      days: ReadonlyArray<DayKey>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Notes the reports on each environment's row (first and last report,
     * newest storage reading, final report) and each day's largest reading.
     */
    readonly note: (
      notes: ReadonlyArray<ReportNote>,
      storageDays: ReadonlyArray<StorageDay>,
    ) => Effect.Effect<void, PersistenceError>;

    /** Keeps a dead letter, once however often it is given. */
    readonly addDeadLetter: (
      letter: DeadLetter,
    ) => Effect.Effect<void, PersistenceError>;

    /** The total of each meter in a scope over a range. */
    readonly totals: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<MeterTotals, PersistenceError>;

    /** The steps of a range that have anything in a scope, oldest first. */
    readonly series: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<ReadonlyArray<UsageBucket>, PersistenceError>;

    /**
     * Workspaces over a range: ranked, only those with any of the meter;
     * listed, only those with any usage, in no order.
     */
    readonly workspaces: (
      range: UsageRange,
      selection: WorkspaceSelection,
    ) => Effect.Effect<ReadonlyArray<WorkspaceUsage>, PersistenceError>;

    /**
     * Environments over a range: ranked, only those with any of the meter;
     * in a workspace or listed, every one the ledger holds, in no order.
     */
    readonly environments: (
      range: UsageRange,
      selection: EnvironmentSelection,
    ) => Effect.Effect<ReadonlyArray<EnvironmentUsage>, PersistenceError>;

    /** How many environments and workspaces counted anything in a scope over a range. */
    readonly active: (
      scope: UsageScope,
      range: UsageRange,
    ) => Effect.Effect<ActiveCounts, PersistenceError>;

    /** The environments with the largest newest storage reading, largest first. */
    readonly largestStorage: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<EnvironmentStorage>, PersistenceError>;

    /** The newest dead letters, and how many are kept. */
    readonly deadLetters: (
      limit: number,
    ) => Effect.Effect<DeadLetters, PersistenceError>;
  }
>()("@durablehooks/usage/application/LedgerRepository") {}
