/**
 * Which integration files one CI runner takes: `bun scripts/integration-shard.ts
 * <shard> <shards>` prints them, one per line, for `bun run test:integration`.
 *
 * The files run one after another, each deploying a stack of its own, so a
 * runner takes as long as its files add up to. They are packed by how long
 * each took (`test/integration/timings.json`, which Bun writes with
 * `--update-timings`), the slowest first, each onto the runner with the
 * least so far. Bun's own `--shard` balances by time too, but keeps the files
 * in the order of their names and only chooses where to cut, so one slow file
 * (the relay's, a minute and a half) drags its neighbours into a runner with
 * it.
 *
 * A file the timings do not name is still run, weighed as the average of
 * those they do, so a new file is never left out: refresh the timings when
 * one is added, or one has grown slower.
 */
import { Glob } from "bun";

/** The files `bun test` finds: its four name patterns, at any depth. */
const patterns = ["*.test.*", "*_test.*", "*.spec.*", "*_spec.*"].map(
  (pattern) => new Glob(`**/${pattern}`),
);

/**
 * Packs the files onto `shards` runners: the slowest first (by name among
 * equals), each onto the runner with the least so far (the first among
 * equals). Deterministic, so every runner computes the same packing.
 */
export const pack = (
  files: ReadonlyArray<string>,
  timings: Readonly<Record<string, number>>,
  shards: number,
): ReadonlyArray<ReadonlyArray<string>> => {
  const known = files.flatMap((file) => {
    const ms = timings[file];
    return ms === undefined ? [] : [ms];
  });
  const average =
    known.length === 0 ? 1 : known.reduce((a, b) => a + b, 0) / known.length;
  const weighed = files
    .map((file) => ({ file, ms: timings[file] ?? average }))
    .sort((a, b) => b.ms - a.ms || a.file.localeCompare(b.file));
  const runners = Array.from({ length: shards }, () => ({
    ms: 0,
    files: [] as Array<string>,
  }));
  for (const { file, ms } of weighed) {
    const least = runners.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.ms += ms;
    least.files.push(file);
  }
  return runners.map((runner) => [...runner.files].sort());
};

if (import.meta.main) {
  const [shard, shards] = process.argv.slice(2).map(Number);
  if (
    shard === undefined ||
    shards === undefined ||
    !Number.isInteger(shard) ||
    !Number.isInteger(shards) ||
    shard < 1 ||
    shard > shards
  ) {
    console.error("Usage: bun scripts/integration-shard.ts <shard> <shards>");
    process.exit(2);
  }
  const root = "test/integration";
  const found = new Set<string>();
  for (const glob of patterns) {
    for await (const file of glob.scan(root)) {
      found.add(`${root}/${file}`);
    }
  }
  const { files: timings } = (await Bun.file(
    `${root}/timings.json`,
  ).json()) as {
    files: Record<string, number>;
  };
  const mine = pack([...found], timings, shards)[shard - 1] ?? [];
  // With no files, `bun test` would run every one.
  if (mine.length === 0) {
    console.error(`No files for shard ${shard} of ${shards}`);
    process.exit(1);
  }
  // As paths, not filters: without `./`, Bun runs every file whose path
  // contains the text (`relay.test.ts` would also run `relay.test.tsx`).
  console.log(mine.map((file) => `./${file}`).join("\n"));
}
