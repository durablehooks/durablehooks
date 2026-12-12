/**
 * A temporary directory for one end-to-end run: process logs and the CLI's
 * config directories. The browser runner keeps its own reports in .e2e/.
 *
 * It is removed when the run ends, unless a test failed or
 * `DURABLEHOOKS_E2E_KEEP=1`: then it is kept and its path printed, since the
 * logs in it are what explains the failure.
 *
 * It is listed in the ledger from the moment it exists until it is removed
 * (or kept on purpose), so a run killed outright, even one that never
 * started a process, leaves an entry the reaper finds it by.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Console, Context, Effect, Layer, Ref } from "effect";
import * as LedgerFile from "./LedgerFile.ts";
import * as ProcessTable from "./ProcessTable.ts";

export class RunDirectory extends Context.Service<
  RunDirectory,
  {
    readonly path: string;
    /** A fresh directory inside the run's, named after `label`. */
    readonly directory: (label: string) => Effect.Effect<string>;
    /** Keep the directory when the run ends, to read its logs. */
    readonly keep: Effect.Effect<void>;
  }
>()("e2e/RunDirectory") {
  static readonly layer = Layer.effect(
    RunDirectory,
    Effect.gen(function* () {
      const kept = yield* Ref.make(
        process.env["DURABLEHOOKS_E2E_KEEP"] === "1",
      );
      const runner = yield* ProcessTable.self;
      if (runner === undefined) {
        return yield* Effect.die(
          new Error("this process is not in the process table"),
        );
      }
      const entry = LedgerFile.nextFile(runner, "run-");
      const path = yield* Effect.acquireRelease(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const path = mkdtempSync(join(tmpdir(), "durablehooks-e2e-"));
            yield* LedgerFile.write(entry, {
              runner,
              name: `run directory ${path}`,
              marker: path,
              uniqueMarker: true,
              stage: null,
              ports: [],
              processes: [],
              runDirectory: path,
            });
            return path;
          }),
        ),
        (path) =>
          Effect.gen(function* () {
            if (yield* Ref.get(kept)) {
              yield* Console.error(`End-to-end logs are kept in ${path}`);
            } else {
              yield* Effect.sync(() =>
                rmSync(path, { recursive: true, force: true }),
              );
            }
            // Removed or kept on purpose: either way, not the reaper's.
            yield* Effect.sync(() => LedgerFile.removeSync(entry));
          }),
      );
      let counter = 0;
      const directory = (label: string) =>
        Effect.sync(() => {
          counter += 1;
          const safe = label.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40);
          return mkdtempSync(
            join(path, `${String(counter).padStart(3, "0")}-${safe}-`),
          );
        });
      return RunDirectory.of({ path, directory, keep: Ref.set(kept, true) });
    }),
  );
}
