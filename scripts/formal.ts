/**
 * `bun run formal`: model-checks every TLA+ model under `formal/` with TLC
 * and fails on any violation (.claude/skills/formal-verification).
 *
 * Each `.cfg` under `formal/` is one check: `MCHandout.race.cfg` checks the
 * module named before its first dot, `MCHandout.tla`, beside it. So a
 * model checked under several bounds has a file per bound, and each runs
 * in seconds.
 *
 * TLC is the pinned `tla2tools.jar`, fetched once per machine into
 * `~/.cache/durablehooks/tla/` (as `scripts/sync-repos.ts` keeps `repos/`),
 * and refused unless its SHA-256 is the one pinned here: a jar is code
 * this runs. The kept jar is hashed again on every run, and fetched again
 * if it is not the pinned one. It needs Java 11 or later on the `PATH`. Its working files go
 * in a temporary folder, so a run leaves nothing in the checkout.
 *
 * `bun run formal formal/handout` checks only the models under that path,
 * and `bun run formal --shard=1/2` only every other configuration, from the
 * first: CI checks the models on two runners at once (`shardOf`).
 */
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { $ } from "bun";

/** The TLC release, and what its jar must hash to. */
export const tlc = {
  version: "v1.7.4",
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
} as const;

const root = `${import.meta.dir}/..`;

const cache = `${process.env["XDG_CACHE_HOME"] ?? `${homedir()}/.cache`}/durablehooks/tla`;

/** The module a configuration checks: its name up to the first dot. */
export const moduleOf = (cfg: string): string =>
  join(dirname(cfg), `${basename(cfg).split(".")[0]}.tla`);

/** What a run of TLC came to, from its exit code and its output. */
export type Verdict =
  | { readonly kind: "passed"; readonly summary: string }
  | { readonly kind: "failed"; readonly reason: string };

/**
 * TLC exits 0 only when it explored every state and found nothing; it
 * exits otherwise on a violation, a deadlock, or a model it could not
 * read. The line it ends a pass with is required too, so a run cut short
 * is never taken for a pass.
 */
export const verdictOf = (exitCode: number, output: string): Verdict => {
  if (
    exitCode !== 0 ||
    !output.includes("Model checking completed. No error has been found.")
  ) {
    const error = output
      .split("\n")
      .find((line) => line.startsWith("Error:"))
      ?.replace(/^Error:\s*/, "");
    return { kind: "failed", reason: error ?? `TLC exited ${exitCode}` };
  }
  // The last count is the whole run's; the ones before are its progress.
  const states = [...output.matchAll(/([\d,]+) distinct states found/g)].at(
    -1,
  )?.[1];
  return {
    kind: "passed",
    summary:
      states === undefined
        ? "passed"
        : `${Number(states.replaceAll(",", "")).toLocaleString("en")} distinct states`,
  };
};

/** Whether these bytes are the pinned jar. */
export const isPinned = (bytes: Uint8Array): boolean =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === tlc.sha256;

/**
 * Whether the file at `path` is the pinned jar: there, and hashing to the
 * pin. A jar kept from an earlier run is code too, and a damaged or
 * replaced one is not run.
 */
export const isKept = async (path: string): Promise<boolean> => {
  const file = Bun.file(path);
  return (await file.exists()) && isPinned(await file.bytes());
};

/** The pinned jar: the one kept, if it still is that, or fetched and checked. */
const jar = async (): Promise<string> => {
  const path = `${cache}/tla2tools-${tlc.version}.jar`;
  if (await isKept(path)) return path;
  await mkdir(cache, { recursive: true });
  const url = `https://github.com/tlaplus/tlaplus/releases/download/${tlc.version}/tla2tools.jar`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`could not fetch ${url}: ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!isPinned(bytes)) {
    throw new Error(
      `${url} did not hash to the pinned ${tlc.sha256}: not used`,
    );
  }
  // Written beside it, then renamed, so a run never finds half a jar.
  const staging = `${path}.${crypto.randomUUID()}.tmp`;
  await Bun.write(staging, bytes);
  await rename(staging, path);
  return path;
};

/** Every configuration under the paths asked for, or under `formal/`. */
const configurations = async (
  paths: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> => {
  const found = await Array.fromAsync(
    new Bun.Glob("formal/**/*.cfg").scan({ cwd: root }),
  );
  return found
    .filter(
      (cfg) =>
        paths.length === 0 ||
        paths.some((path) => cfg.startsWith(relative(root, join(root, path)))),
    )
    .sort();
};

/**
 * The configurations runner `shard` of `shards` checks: every `shards`th
 * of them in order, from the `shard`th. Each takes from half a minute to
 * three on CI's two cores, and dealt in turn they come out about even;
 * every configuration is some runner's, and only one's.
 */
export const shardOf = (
  cfgs: ReadonlyArray<string>,
  shard: number,
  shards: number,
): ReadonlyArray<string> =>
  cfgs.filter((_, index) => index % shards === shard - 1);

/** `--shard=<i>/<n>`, or the whole run when it is not given. */
export const readShard = (
  args: ReadonlyArray<string>,
): { readonly shard: number; readonly shards: number } | undefined => {
  const given = args.find((arg) => arg.startsWith("--shard="));
  if (given === undefined) return undefined;
  const match = /^--shard=(\d+)\/(\d+)$/.exec(given);
  const shard = Number(match?.[1]);
  const shards = Number(match?.[2]);
  if (match === null || shards < 1 || shard < 1 || shard > shards) {
    throw new Error(`${given}: expected --shard=<i>/<n>, 1 <= i <= n`);
  }
  return { shard, shards };
};

const check = async (
  jarPath: string,
  cfg: string,
): Promise<{ readonly verdict: Verdict; readonly output: string }> => {
  const meta = await mkdtemp(join(tmpdir(), "durablehooks-tlc-"));
  try {
    const run =
      await $`java -XX:+UseParallelGC -cp ${jarPath} tlc2.TLC -workers auto -deadlock -metadir ${meta} -config ${basename(cfg)} ${basename(moduleOf(cfg))}`
        .cwd(join(root, dirname(cfg)))
        .nothrow()
        .quiet();
    const output = `${run.stdout.toString()}${run.stderr.toString()}`;
    return { verdict: verdictOf(run.exitCode, output), output };
  } finally {
    await rm(meta, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const java = await $`java -version`.nothrow().quiet();
  if (java.exitCode !== 0) {
    console.error("formal: TLC needs Java 11 or later on the PATH.");
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const sharded = readShard(args);
  const all = await configurations(
    args.filter((arg) => !arg.startsWith("--shard=")),
  );
  const cfgs =
    sharded === undefined ? all : shardOf(all, sharded.shard, sharded.shards);
  if (all.length === 0) {
    console.error("formal: no model under formal/ matches.");
    process.exit(1);
  }
  if (cfgs.length === 0) {
    // More runners than models: this one has none, which is no failure.
    console.log("formal: no model is this shard's.");
    process.exit(0);
  }
  const jarPath = await jar();
  let failed = 0;
  for (const cfg of cfgs) {
    const started = performance.now();
    const { verdict, output } = await check(jarPath, cfg);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    if (verdict.kind === "passed") {
      console.log(`✓ ${cfg}: ${verdict.summary}, ${seconds} s`);
    } else {
      failed++;
      console.error(`✗ ${cfg}: ${verdict.reason}\n\n${output}`);
    }
  }
  if (failed > 0) process.exit(1);
}
