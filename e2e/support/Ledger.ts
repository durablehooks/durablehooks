/**
 * What this run has started, written down where a later run can find it.
 *
 * A run killed with SIGKILL runs no finalizer, so everything it started
 * would be left running, and its stage's files left in `.alchemy/`. Each
 * process the harness supervises therefore has an entry, one file in
 * `.alchemy/e2e/`, naming the runner (this test process), the marker its
 * root's command line carries, its stage and ports if it is a stack, and
 * every process in its tree as last seen. The entry is removed only once
 * the tree is stopped and the stage's files are gone. `Reaper` deals with
 * the entries of runners that died. The run's temporary directory has an
 * entry of its own, written by `RunDirectory` when it makes it
 * (`LedgerFile`).
 *
 * The same records are kept in memory for the last-resort `exit` handler,
 * which can only do synchronous work: it SIGKILLs whatever is still listed.
 */
import { Context, Effect, Layer, type Scope } from "effect";
import * as LedgerFile from "./LedgerFile.ts";
import type { Entry } from "./LedgerFile.ts";
import * as ProcessTable from "./ProcessTable.ts";
import { RunDirectory } from "./RunDirectory.ts";

/**
 * Processes that carry an entry's unique marker and were re-parented to
 * `init` after its runner started: started by it, then orphaned before they
 * could be listed.
 */
export const strays = (
  table: ReadonlyArray<ProcessTable.ProcessInfo>,
  entry: Entry,
): ReadonlyArray<ProcessTable.ProcessInfo> =>
  entry.uniqueMarker
    ? table.filter(
        (process) =>
          process.ppid === 1 &&
          process.command.includes(entry.marker) &&
          ProcessTable.startedAtMillis(process.startedAt) >=
            ProcessTable.startedAtMillis(entry.runner.startedAt),
      )
    : [];

/** The processes an entry still has, and everything below them. */
export const stillRunning = (
  table: ReadonlyArray<ProcessTable.ProcessInfo>,
  entry: Entry,
): ReadonlyArray<ProcessTable.ProcessInfo> =>
  ProcessTable.tree(table, [
    ...entry.processes
      .filter((process) => ProcessTable.sameAs(table, process) !== undefined)
      .map((process) => process.pid),
    ...strays(table, entry).map((process) => process.pid),
  ]);

/**
 * Kills every listed process, and everything below them, now and
 * synchronously. Only for when the run is ending without its finalizers:
 * `process.on("exit")`, or a second Ctrl-C.
 */
export const killListedSync = (): void => {
  if (LedgerFile.listed.size === 0) {
    return;
  }
  const table = ProcessTable.snapshotSync();
  for (const entry of LedgerFile.listed.values()) {
    for (const process of [...stillRunning(table, entry)].reverse()) {
      for (const target of process.pgid === process.pid
        ? [-process.pid, process.pid]
        : [process.pid]) {
        try {
          globalThis.process.kill(target, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
  }
};

export interface Handle {
  readonly file: string;
  readonly update: (
    change: Partial<Pick<Entry, "processes" | "ports" | "stage">>,
  ) => Effect.Effect<void>;
  /** Leave the entry for the reaper: clean-up did not finish. */
  readonly abandon: Effect.Effect<void>;
}

export class Ledger extends Context.Service<
  Ledger,
  {
    readonly runner: ProcessTable.Recorded;
    /**
     * Writes an entry, and removes it when the scope closes, unless it was
     * abandoned. Open it before starting what it describes, so it is removed
     * after that is stopped.
     */
    readonly open: (
      entry: Omit<Entry, "runner" | "runDirectory" | "uniqueMarker"> & {
        readonly uniqueMarker?: boolean;
      },
    ) => Effect.Effect<Handle, never, Scope.Scope>;
  }
>()("e2e/Ledger") {
  static readonly layer = Layer.effect(
    Ledger,
    Effect.gen(function* () {
      const runner = yield* ProcessTable.self;
      if (runner === undefined) {
        return yield* Effect.die(
          new Error("this process is not in the process table"),
        );
      }
      const run = yield* RunDirectory;
      const open = (
        initial: Omit<Entry, "runner" | "runDirectory" | "uniqueMarker"> & {
          readonly uniqueMarker?: boolean;
        },
      ) =>
        Effect.gen(function* () {
          const file = LedgerFile.nextFile(runner);
          let current: Entry = {
            uniqueMarker: true,
            ...initial,
            runner,
            runDirectory: run.path,
          };
          let abandoned = false;
          yield* Effect.acquireRelease(LedgerFile.write(file, current), () =>
            Effect.sync(() => {
              if (!abandoned) {
                LedgerFile.removeSync(file);
              }
            }),
          );
          return {
            file,
            update: (change) =>
              Effect.suspend(() => {
                current = { ...current, ...change };
                return LedgerFile.write(file, current);
              }),
            abandon: Effect.sync(() => {
              abandoned = true;
            }),
          } satisfies Handle;
        });

      return Ledger.of({ runner, open });
    }),
  );
}
