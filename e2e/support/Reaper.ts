/**
 * Cleans up after end-to-end runs that died without cleaning up.
 *
 * A ledger entry whose runner is no longer running (by pid and start time)
 * was left by a run that was killed. For each one, the reaper stops what the
 * entry lists and everything below it, then removes the stage's files, then
 * the entry. A root is killed only if its command line still carries the
 * entry's marker; anything else only if it is the same process that was
 * recorded, by pid and start time, or below one that is, or an orphan
 * (re-parented to `init`, started after the runner) whose command line
 * carries a marker only this run's processes carry. Entries of runs that are
 * still going are left alone, so two runs can share a checkout.
 *
 * It also removes the files of any `e2e_` stage that no entry names and no
 * running process carries on its command line: a run killed before it could
 * write its entry. And it removes the instances file (`Instances.ts`) when
 * the `bun run e2e:up` (or run) that wrote it is dead: its stacks were
 * reaped with its entries.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { strays } from "./Ledger.ts";
import { type Entry, EntryJson, isEntryFile } from "./LedgerFile.ts";
import * as Instances from "./Instances.ts";
import * as ProcessTable from "./ProcessTable.ts";
import * as Repository from "./Repository.ts";
import * as StageFiles from "../../test/support/StageFiles.ts";
import * as LocalStack from "./LocalStack.ts";
import * as Mailbox from "./Mailbox.ts";

export interface Reaped {
  readonly entry: string;
  readonly name: string;
  readonly stopped: ReadonlyArray<ProcessTable.Recorded>;
  readonly removed: ReadonlyArray<string>;
}

const decodeEntry = Schema.decodeUnknownOption(EntryJson);

const readEntries = Effect.sync(() => {
  let names: ReadonlyArray<string>;
  try {
    names = readdirSync(Repository.ledger).filter((name) => isEntryFile(name));
  } catch {
    return [];
  }
  const found: Array<{ readonly file: string; readonly entry: Entry }> = [];
  for (const name of names) {
    const file = join(Repository.ledger, name);
    const entry = decodeEntry(readFileSync(file, "utf8"));
    if (Option.isSome(entry)) {
      found.push({ file, entry: entry.value });
    } else {
      // Half-written by a run that died mid-write: nothing to act on.
      rmSync(file, { force: true });
    }
  }
  return found;
});

/** The processes of an entry that are still ours to stop. */
const ours = (table: ReadonlyArray<ProcessTable.ProcessInfo>, entry: Entry) => {
  const [root, ...rest] = entry.processes;
  const pids: Array<number> = [];
  if (root !== undefined) {
    const running = ProcessTable.sameAs(table, root);
    if (running !== undefined && running.command.includes(entry.marker)) {
      pids.push(running.pid);
    }
  }
  for (const recorded of rest) {
    if (ProcessTable.sameAs(table, recorded) !== undefined) {
      pids.push(recorded.pid);
    }
  }
  // Started by the dead runner but never listed, such as a child spawned
  // just before it died: found by the entry's marker, if it is unique.
  for (const stray of strays(table, entry)) {
    pids.push(stray.pid);
  }
  return pids;
};

export const reap = Effect.fn("Reaper.reap")(function* () {
  const table = yield* ProcessTable.snapshot;
  const entries = yield* readEntries;
  const reaped: Array<Reaped> = [];

  for (const { file, entry } of entries) {
    if (ProcessTable.sameAs(table, entry.runner) !== undefined) {
      continue;
    }
    const pids = ours(table, entry);
    const stopped =
      pids.length === 0
        ? []
        : yield* ProcessTable.stop(pids, {
            polite: "SIGINT",
            grace: "10 seconds",
          });
    // The stage's files, and the mail it sent (`Mailbox.ts`).
    const removed =
      entry.stage === null
        ? []
        : [
            ...(yield* StageFiles.remove(entry.stage)),
            ...(yield* Mailbox.removeFor(LocalStack.mailTag(entry.stage))),
          ];
    // The dead runner's temporary directory, if it is one this harness made.
    const runDirectory =
      basename(entry.runDirectory).startsWith("durablehooks-e2e-") &&
      existsSync(entry.runDirectory)
        ? [entry.runDirectory]
        : [];
    yield* Effect.sync(() => {
      for (const directory of runDirectory) {
        rmSync(directory, { recursive: true, force: true });
      }
      rmSync(file, { force: true });
    });
    reaped.push({
      entry: file,
      name: entry.name,
      stopped,
      removed: [...removed, ...runDirectory],
    });
  }

  // Stages on disk that no entry names and nothing running carries.
  const named = new Set(
    (yield* readEntries).flatMap(({ entry }) =>
      entry.stage === null ? [] : [entry.stage],
    ),
  );
  const now = yield* ProcessTable.snapshot;
  for (const stage of yield* StageFiles.stagesOnDisk(Repository.stagePrefix)) {
    const running = now.some((process) =>
      process.command.includes(`--stage ${stage}`),
    );
    if (!named.has(stage) && !running) {
      const removed = [
        ...(yield* StageFiles.remove(stage)),
        ...(yield* Mailbox.removeFor(LocalStack.mailTag(stage))),
      ];
      reaped.push({
        entry: "(no entry)",
        name: `stage ${stage}`,
        stopped: [],
        removed,
      });
    }
  }
  const instances = yield* Instances.read;
  if (
    Option.isSome(instances) &&
    ProcessTable.sameAs(now, instances.value.runner) === undefined
  ) {
    yield* Effect.sync(Instances.removeFiles);
    reaped.push({
      entry: Instances.file,
      name: `the instances of pid ${instances.value.runner.pid}`,
      stopped: [],
      removed: [Instances.file],
    });
  }
  yield* Effect.sync(() => {
    try {
      // Leave no empty ledger directory behind.
      rmdirSync(Repository.ledger);
    } catch {
      // Missing, or holding a running run's entries.
    }
  });
  return reaped;
});

/** Says what was reaped, for a person. */
export const describe = (reaped: ReadonlyArray<Reaped>): string =>
  reaped.length === 0
    ? "Nothing left behind by earlier end-to-end runs."
    : reaped
        .map((one) =>
          [
            `Cleaned up after ${one.name}:`,
            ...one.stopped.map(
              (p) => `  stopped ${p.pid}  ${p.command.slice(0, 120)}`,
            ),
            ...one.removed.map((path) => `  removed ${path}`),
          ].join("\n"),
        )
        .join("\n");
