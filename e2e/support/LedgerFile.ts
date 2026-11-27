/**
 * One entry of the ledger as a file in `.alchemy/e2e/`: its schema, and
 * writing and removing it.
 *
 * Kept apart from `Ledger`, which opens entries for processes, so that
 * `RunDirectory` can list the run's temporary directory the moment it makes
 * it, before anything else exists. A run killed before it started a single
 * process still leaves an entry naming its directory, and the reaper
 * removes the directory once the runner is dead.
 *
 * Every entry written is also kept in memory, for the last-resort `exit`
 * handler, which can only do synchronous work.
 */
import {
  mkdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import * as ProcessTable from "./ProcessTable.ts";
import * as Repository from "./Repository.ts";

export const Entry = Schema.Struct({
  /** The test process that started it; while it runs, nobody reaps this. */
  runner: ProcessTable.Recorded,
  name: Schema.String,
  /** Text the root's command line must contain before the reaper kills it. */
  marker: Schema.String,
  /**
   * Whether the marker names only this run's processes (a random stage, a
   * temporary path). Then an orphan that carries it is found by it too.
   * `dh`'s marker is the CLI's path, which a person's own `dh` shares.
   */
  uniqueMarker: Schema.Boolean,
  stage: Schema.NullOr(Schema.String),
  ports: Schema.Array(Schema.Int),
  /** The root first, then everything below it as last seen. */
  processes: Schema.Array(ProcessTable.Recorded),
  /** The runner's temporary directory, removed with the entry by a reaper. */
  runDirectory: Schema.String,
});
export type Entry = typeof Entry.Type;

export const EntryJson = Schema.fromJsonString(Entry);

/**
 * Whether a file in `.alchemy/e2e/` is an entry: `<runner pid>-...json`.
 * The instances file and the account counter live beside them.
 */
export const isEntryFile = (name: string): boolean =>
  /^\d+-[a-z-]*\d+\.json$/.test(name);

/** Entry numbers, shared by every ledger in this process. */
let counter = 0;

/** A file name for a new entry of this runner's. */
export const nextFile = (runner: ProcessTable.Recorded, kind = ""): string => {
  counter += 1;
  return join(Repository.ledger, `${runner.pid}-${kind}${counter}.json`);
};

/** Everything still listed, by entry file: read by the `exit` handler. */
export const listed = new Map<string, Entry>();

/** Writes an entry whole, so a reader never sees half of one. */
export const write = (file: string, entry: Entry) =>
  Effect.gen(function* () {
    const text = yield* Schema.encodeEffect(EntryJson)(entry).pipe(
      Effect.orDie,
    );
    yield* Effect.sync(() => {
      mkdirSync(Repository.ledger, { recursive: true });
      const temporary = `${file}.${globalThis.process.pid}.tmp`;
      writeFileSync(temporary, text);
      renameSync(temporary, file);
      listed.set(file, entry);
    });
  });

/** Removes an entry, and the ledger directory if that leaves it empty. */
export const removeSync = (file: string): void => {
  rmSync(file, { force: true });
  listed.delete(file);
  try {
    rmdirSync(Repository.ledger);
  } catch {
    // Not empty: other entries, perhaps another run's.
  }
};
