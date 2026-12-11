/**
 * The ledger's side of usage: what the meter Worker does with a batch of
 * reports, what the admin Worker does before an environment's directory
 * row goes, and what becomes of a report that could not be recorded.
 *
 * A batch is written in four steps, each a statement or a bounded few and
 * each harmless to repeat, so a batch that fails part-way is delivered
 * again and ends in the same state (docs/usage.md, "The meter Worker"):
 * attribute the environments the ledger has no workspace for; write the
 * hours, newest version wins; roll the days they touch up again from the
 * hours; note each report. The reads count on that order (an environment
 * has its row before any of its hours: `LedgerRepositoryD1`'s
 * `environmentGroup`). Only then is each environment told what is
 * settled: a batch that fails tells no one, and the objects send again.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer } from "effect";
import { DeadLetter } from "../domain/DeadLetter.ts";
import { LedgerBatch } from "../domain/LedgerBatch.ts";
import type { Settlement } from "../domain/Settlement.ts";
import type { UsageReport } from "../domain/UsageReport.ts";
import type { WorkspaceRef } from "../domain/UsageScope.ts";
import { LedgerRepository } from "./LedgerRepository.ts";
import { Owners } from "./Owners.ts";

export class Ledger extends Context.Service<
  Ledger,
  {
    /**
     * Records a batch of reports and answers, per environment, the hours
     * its reports named, each at the highest version they carried, which
     * the ledger now holds or holds newer than.
     */
    readonly record: (
      reports: ReadonlyArray<UsageReport>,
    ) => Effect.Effect<ReadonlyArray<Settlement>, PersistenceError>;

    /**
     * Stores an environment's workspace, ahead of its directory row going,
     * so its usage keeps an owner after it is deleted. Harmless to repeat.
     */
    readonly attribute: (
      environmentId: EnvironmentId,
      workspaceId: WorkspaceRef,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Keeps a report that could not be recorded, by the queue's identifier
     * of its message, once however often it is given.
     */
    readonly deadLetter: (letter: {
      readonly id: string;
      readonly environmentId: EnvironmentId | null;
      readonly reason: string;
      readonly message: string;
    }) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/usage/application/Ledger") {
  static readonly layer = Layer.effect(
    Ledger,
    Effect.gen(function* () {
      const repository = yield* LedgerRepository;
      const owners = yield* Owners;

      /**
       * Asks the directory for the environments with no workspace yet, and
       * stores what it says, or a row with none. A directory that cannot
       * answer does not hold up the usage: its environments are asked
       * about again with the next batch that names them.
       */
      const attributeBatch = Effect.fn("Ledger.attributeBatch")(function* (
        environmentIds: ReadonlyArray<EnvironmentId>,
      ) {
        const missing = yield* repository.unattributed(environmentIds);
        if (missing.length === 0) {
          return;
        }
        const found = yield* owners
          .of(missing)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "could not ask the directory who owns these environments",
                error,
              ).pipe(Effect.as(new Map<EnvironmentId, WorkspaceRef | null>())),
            ),
          );
        yield* repository.attribute(
          missing.map((environmentId) => ({
            environmentId,
            workspaceId: found.get(environmentId) ?? null,
          })),
        );
      });

      const record = Effect.fn("Ledger.record")(function* (
        reports: ReadonlyArray<UsageReport>,
      ) {
        if (reports.length === 0) {
          return [];
        }
        const now = yield* DateTime.now;
        const batch = LedgerBatch.of(reports);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.usage.reports": reports.length,
          "durablehooks.usage.hours": batch.hours.length,
        });
        yield* attributeBatch(batch.environmentIds);
        yield* repository.writeHours(batch.hours, now);
        yield* repository.rollUp(batch.days);
        yield* repository.note(batch.notes, batch.storageDays);
        return batch.settlements;
      });

      const attribute = Effect.fn("Ledger.attribute")(function* (
        environmentId: EnvironmentId,
        workspaceId: WorkspaceRef,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": environmentId,
        });
        yield* repository.attribute([{ environmentId, workspaceId }]);
      });

      const deadLetter = Effect.fn("Ledger.deadLetter")(function* (letter: {
        readonly id: string;
        readonly environmentId: EnvironmentId | null;
        readonly reason: string;
        readonly message: string;
      }) {
        yield* repository.addDeadLetter(
          new DeadLetter({ ...letter, at: yield* DateTime.now }),
        );
      });

      return Ledger.of({ record, attribute, deadLetter });
    }),
  );
}
