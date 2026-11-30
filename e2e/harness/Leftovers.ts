/**
 * What a stage left behind, gathered for the harness's own tests: processes
 * that carry its name or were recorded for it, ports still open, and entries
 * added to `.alchemy/` since a listing taken before it started.
 *
 * Entries that belong to other stages this run is still using (the world's,
 * if journeys ran first) are not counted.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { type Entry, EntryJson, isEntryFile } from "../support/LedgerFile.ts";
import * as Ports from "../support/Ports.ts";
import * as ProcessTable from "../support/ProcessTable.ts";
import * as Repository from "../support/Repository.ts";
import * as StageFiles from "../../test/support/StageFiles.ts";

export interface Leftovers {
  readonly processes: ReadonlyArray<string>;
  readonly openPorts: ReadonlyArray<number>;
  readonly added: ReadonlyArray<string>;
}

/** Every ledger entry on disk now. */
export const entries = Effect.sync(() => {
  if (!existsSync(Repository.ledger)) {
    return [];
  }
  return readdirSync(Repository.ledger)
    .filter(isEntryFile)
    .flatMap((name) => {
      const entry = Schema.decodeUnknownOption(EntryJson)(
        readFileSync(join(Repository.ledger, name), "utf8"),
      );
      return Option.isSome(entry)
        ? [{ file: join(Repository.ledger, name), entry: entry.value }]
        : [];
    });
});

/** The entry for a stage, while it is listed. */
export const entryFor = (stage: string) =>
  Effect.map(entries, (all) => all.find(({ entry }) => entry.stage === stage));

/**
 * What the local simulators share between every stage: the first stage a
 * checkout ever runs makes them (in CI, every run's first), and every
 * stage after uses them. They are no stage's to remove, so their arrival
 * is not a leftover: the folders of D1, email and the Secrets Store, the
 * folder of the object namespace each of D1 and the Secrets Store keeps
 * its data in, and the `metadata.sqlite` each such namespace keeps beside
 * the files of its objects.
 */
const local = join(StageFiles.alchemy, "local");
const d1Namespace = join(local, "d1", "cloudflare-runtime-D1DatabaseObject");
const secretsStoreNamespace = join(
  local,
  "secrets-store",
  StageFiles.secretsStoreNamespace,
);
const sharedBySimulators = new Set([
  join(local, "cache"),
  join(local, "d1"),
  join(local, "email"),
  join(local, "secrets-store"),
  secretsStoreNamespace,
  ...[d1Namespace, secretsStoreNamespace].flatMap((namespace) =>
    ["", "-shm", "-wal"].map((suffix) =>
      join(namespace, `metadata.sqlite${suffix}`),
    ),
  ),
]);

export const gather = (options: {
  readonly stage: string;
  readonly ports: ReadonlyArray<number>;
  readonly recorded: ReadonlyArray<ProcessTable.Recorded>;
  readonly before: ReadonlySet<string>;
}) =>
  Effect.gen(function* () {
    const table = yield* ProcessTable.snapshot;
    const processes = table
      .filter(
        (process) =>
          process.command.includes(options.stage) ||
          options.recorded.some(
            (recorded) =>
              ProcessTable.sameAs([process], recorded) !== undefined,
          ),
      )
      .map((process) => `${process.pid} ${process.command.slice(0, 160)}`);
    const openPorts: Array<number> = [];
    for (const port of options.ports) {
      if (!(yield* Ports.isClosed(port))) openPorts.push(port);
    }
    // Others still running in this run keep their own files.
    const others: ReadonlyArray<Entry> = (yield* entries)
      .map(({ entry }) => entry)
      .filter((entry) => entry.stage !== options.stage);
    const theirs = new Set<string>();
    for (const entry of others) {
      if (entry.stage !== null) {
        for (const path of yield* StageFiles.footprint(entry.stage))
          theirs.add(path);
      }
    }
    const otherFiles = new Set(
      (yield* entries)
        .filter(({ entry }) => entry.stage !== options.stage)
        .map(({ file }) => file),
    );
    const added = [...(yield* StageFiles.listing)].filter(
      (path) =>
        !options.before.has(path) &&
        !theirs.has(path) &&
        !otherFiles.has(path) &&
        !sharedBySimulators.has(path) &&
        // SQLite's journal beside a database that was already there, such
        // as a namespace's shared `metadata.sqlite`, open by someone.
        !options.before.has(path.replace(/-(shm|wal)$/, "")),
    );
    const leftovers: Leftovers = { processes, openPorts, added };
    return leftovers;
  });

export const none: Leftovers = { processes: [], openPorts: [], added: [] };
