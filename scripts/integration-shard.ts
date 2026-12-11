/**
 * Which integration lanes one CI runner takes: `bun scripts/integration-shard.ts
 * <shard> <shards>` prints them, one per line, for
 * `bun run test:integration --lane=...`.
 *
 * A lane (`test/integration/Lanes.ts`) is a stack its files share, deployed
 * once, so a runner takes as long as its lanes add up to, run one after
 * another on a runner's two cores. They are packed by how long each took
 * (`test/integration/timings.json`, which `bun run test:integration
 * --update-timings` writes), the slowest first, each onto the runner with
 * the least so far.
 *
 * A lane the timings do not name is still run, weighed as the average of
 * those they do, so a new lane is never left out: refresh the timings when
 * one is added, or one has grown slower.
 */
import * as Lanes from "../test/integration/Lanes.ts";

/**
 * Packs the lanes onto `shards` runners: the slowest first (by name among
 * equals), each onto the runner with the least so far (the first among
 * equals). Deterministic, so every runner computes the same packing.
 */
export const pack = (
  lanes: ReadonlyArray<string>,
  timings: Readonly<Record<string, number>>,
  shards: number,
): ReadonlyArray<ReadonlyArray<string>> => {
  const known = lanes.flatMap((lane) => {
    const ms = timings[lane];
    return ms === undefined ? [] : [ms];
  });
  const average =
    known.length === 0 ? 1 : known.reduce((a, b) => a + b, 0) / known.length;
  const weighed = lanes
    .map((lane) => ({ lane, ms: timings[lane] ?? average }))
    .sort((a, b) => b.ms - a.ms || a.lane.localeCompare(b.lane));
  const runners = Array.from({ length: shards }, () => ({
    ms: 0,
    lanes: [] as Array<string>,
  }));
  for (const { lane, ms } of weighed) {
    const least = runners.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.ms += ms;
    least.lanes.push(lane);
  }
  return runners.map((runner) => [...runner.lanes].sort());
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
  const { lanes: timings = {} } = (await Bun.file(
    "test/integration/timings.json",
  ).json()) as { lanes?: Record<string, number> };
  const mine = pack(Lanes.names, timings, shards)[shard - 1] ?? [];
  // With no lanes, `bun run test:integration` would run every one.
  if (mine.length === 0) {
    console.error(`No lanes for shard ${shard} of ${shards}`);
    process.exit(1);
  }
  console.log(mine.join("\n"));
}
