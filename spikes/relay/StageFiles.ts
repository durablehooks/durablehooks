/**
 * What `alchemy dev spikes/relay/alchemy.run.ts --stage <stage>` leaves in
 * `.alchemy/`, found and removed, for the spike's own stack (`RelaySpike`).
 *
 * The product's `test/support/StageFiles.ts` does this for the stack named
 * `Durablehooks` and knows about D1; this is the same idea, cut down to
 * what the spike's stack makes (found by running it and looking):
 *
 * - `state/RelaySpike/<stage>/`: Alchemy's record of the stage.
 * - `bundles/RelaySpike-<stage>-<Worker>/`: each Worker's bundle.
 * - `local/cache/<worker name>/`: each Worker's cache simulator.
 * - `local/<worker name>-RelayObject/`: the relay objects' SQLite files.
 * - `log/<time>-pid<pid>.ndjson`: a run log that names the stage.
 *
 * Worker names are random, so they are read from the stage's state before
 * it is removed. Nothing is removed that the stage's state does not name or
 * that does not carry the stage in its name.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";

export const alchemy = join(
  new URL("../..", import.meta.url).pathname,
  ".alchemy",
);
const stack = "RelaySpike";

const decodeState = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      attr: Schema.optionalKey(
        Schema.Struct({ workerName: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);

const entries = (directory: string): ReadonlyArray<string> =>
  existsSync(directory) ? readdirSync(directory) : [];

/** The random Worker names the stage's state holds now, added to `into`. */
export const remember = (stage: string, into = new Set<string>()) => {
  const directory = join(alchemy, "state", stack, stage);
  for (const file of entries(directory)) {
    if (!file.endsWith(".json")) continue;
    const parsed = decodeState(readFileSync(join(directory, file), "utf8"));
    const name = Option.getOrUndefined(parsed)?.attr?.workerName;
    if (name !== undefined) into.add(name);
  }
  return into;
};

/** Every path in `.alchemy/` that belongs to the stage. */
export const footprint = (
  stage: string,
  workers: Set<string> = new Set(),
): ReadonlyArray<string> => {
  const names = remember(stage, new Set(workers));
  const at = (...parts: ReadonlyArray<string>) => join(alchemy, ...parts);
  const found = [at("state", stack, stage)];
  for (const name of entries(at("bundles"))) {
    if (name.startsWith(`${stack}-${stage}-`)) found.push(at("bundles", name));
  }
  const owned = (name: string) =>
    [...names].some(
      (worker) => name === worker || name.startsWith(`${worker}-`),
    );
  for (const name of entries(at("local", "cache"))) {
    if (owned(name)) found.push(at("local", "cache", name));
  }
  for (const name of entries(at("local"))) {
    if (owned(name)) found.push(at("local", name));
  }
  for (const name of entries(at("log"))) {
    const path = at("log", name);
    if (!statSync(path).isFile()) continue;
    const head = readFileSync(path).subarray(0, 65_536).toString("utf8");
    if (head.includes(`"${stage}"`) || head.includes(`--stage ${stage}`)) {
      found.push(path);
    }
  }
  return found.filter((path) => existsSync(path));
};

/** Removes everything the stage left, and returns what was removed. */
export const remove = (stage: string, workers?: Set<string>) => {
  const paths = footprint(stage, workers);
  for (const path of paths) rmSync(path, { recursive: true, force: true });
  // An empty `state/RelaySpike/` is the stack's, and only ours.
  const stackState = join(alchemy, "state", stack);
  if (existsSync(stackState) && entries(stackState).length === 0) {
    rmSync(stackState, { recursive: true, force: true });
  }
  return paths;
};

/** The simulator directories of this stack's Workers that exist now. */
export const localEntries = (): Set<string> => {
  const found = new Set<string>();
  for (const directory of [
    join(alchemy, "local"),
    join(alchemy, "local", "cache"),
  ]) {
    for (const name of entries(directory)) {
      if (name.startsWith("relayspike-")) found.add(join(directory, name));
    }
  }
  return found;
};

/**
 * Removes this stack's simulator directories made since `before`, except
 * those of the Workers in `keep`. For a stage whose state is already gone
 * when it is cleaned up, as `@alchemy.run/test`'s destroy leaves it: its
 * Worker names cannot be read any more, but its directories are the new
 * ones, and nothing else in this checkout makes `relayspike-` directories.
 */
export const removeLocalSince = (
  before: Set<string>,
  keep: Set<string>,
): ReadonlyArray<string> => {
  const removed: Array<string> = [];
  for (const path of localEntries()) {
    if (before.has(path)) continue;
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (
      [...keep].some(
        (worker) => name === worker || name.startsWith(`${worker}-`),
      )
    )
      continue;
    rmSync(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
};
