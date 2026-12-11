#!/usr/bin/env bun
/**
 * `bun run test:integration`: the integration layer, a `bun test` process
 * per lane (`Lanes.ts`), the lanes side by side.
 *
 *   bun run test:integration                                 # every lane
 *   bun run test:integration test/integration/deliver.test.ts  # its lane, that file
 *   bun run test:integration --lane=hosted --lane=mail       # those lanes
 *
 * Each lane's stack is deployed once for its files, on a stage and ports of
 * its own, so lanes never meet. Files named run in their lanes, and only
 * they; a file in no lane, or a test file the table does not name, stops
 * the run before anything is deployed.
 *
 * At most `--concurrency` lanes run at once, the longest first by the last
 * timings: a lane for every six cores by default. A lane is a stack of
 * a dozen workerd processes and a Bun that drives them, and each test has
 * a second (`Budget.ts`), which CPU-bound tests (passwords hashed, a
 * hundred attempts) overrun when lanes contend: measured on a 12-core
 * machine already busy, two lanes at once kept every test in it, three
 * broke one budget in most runs, and six took minutes to start their
 * Workers. One lane's output goes straight through,
 * unless `--logs` is given; with several, each lane's results are printed
 * as it ends, so they do not interleave, and everything each lane printed
 * is kept in `--logs=<dir>` (a directory of the system's temporary one by
 * default), a file per lane, named in the summary.
 *
 * `--update-timings` writes how long each lane took to `--timings=<file>`
 * (`test/integration/timings.json` unless given), for
 * `scripts/integration-shard.ts` to pack CI's runners by, and this to run
 * the longest first. Any other flag is passed to every lane's `bun test`.
 *
 * Mail is the one thing lanes share: the local simulator writes every
 * lane's to one folder. It is removed here, once every lane has ended.
 */
import { mkdirSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { Glob } from "bun";
import * as StageFiles from "../support/StageFiles.ts";
import * as Lanes from "./Lanes.ts";

const root = resolve(import.meta.dir, "../..");
const folder = "test/integration";

const args = process.argv.slice(2);
const flag = (name: string) =>
  args
    .filter((arg) => arg.startsWith(`--${name}=`))
    .map((arg) => arg.slice(name.length + 3));
const ours = (arg: string) =>
  ["--lane=", "--concurrency=", "--logs=", "--timings="].some((prefix) =>
    arg.startsWith(prefix),
  ) || arg === "--update-timings";

const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};

// Every test file is in a lane, and every lane's files exist.
const found = new Set<string>();
for (const pattern of ["*.test.*", "*_test.*", "*.spec.*", "*_spec.*"]) {
  for (const file of new Glob(`**/${pattern}`).scanSync(join(root, folder))) {
    found.add(file);
  }
}
const unlisted = [...found].filter((file) => Lanes.laneOf(file) === undefined);
if (unlisted.length > 0) {
  fail(
    `${unlisted.map((file) => `${folder}/${file}`).join(", ")} is in no lane: add it to a lane in ${folder}/Lanes.ts.`,
  );
}
const missing = Lanes.names.flatMap((name) =>
  (Lanes.lanes[name].files as ReadonlyArray<string>).filter(
    (file) => !found.has(file),
  ),
);
if (missing.length > 0) {
  fail(
    `${folder}/Lanes.ts names files that are not there: ${missing.join(", ")}.`,
  );
}

/** The files to run, by lane, in the table's order. */
const chosen = new Map<Lanes.LaneName, Array<string>>();
const named = args.filter((arg) => !arg.startsWith("-"));
const lanesNamed = flag("lane");
for (const name of lanesNamed) {
  if (!(name in Lanes.lanes))
    fail(`There is no lane ${name} in ${folder}/Lanes.ts.`);
}
for (const path of named) {
  const lane = Lanes.laneOf(path);
  if (lane === undefined) {
    fail(`${path} is in no lane: add it to a lane in ${folder}/Lanes.ts.`);
  } else {
    // As a path, not a filter: without `./`, Bun runs every file whose
    // path contains the text.
    const file = `./${relative(root, resolve(path))}`;
    chosen.set(lane, [...(chosen.get(lane) ?? []), file]);
  }
}
if (named.length === 0) {
  for (const name of lanesNamed.length > 0
    ? (lanesNamed as ReadonlyArray<Lanes.LaneName>)
    : Lanes.names) {
    chosen.set(
      name,
      (Lanes.lanes[name].files as ReadonlyArray<string>).map(
        (file) => `./${folder}/${file}`,
      ),
    );
  }
}

const passed = args.filter((arg) => arg.startsWith("-") && !ours(arg));
const concurrency = Math.max(
  1,
  Number(flag("concurrency")[0] ?? Math.floor(availableParallelism() / 6)),
);
const run = (process.env["DURABLEHOOKS_TEST_RUN"] ??= crypto
  .randomUUID()
  .slice(0, 8));
const logs =
  flag("logs")[0] ?? join(tmpdir(), `durablehooks-integration-${run}`);
const alone = chosen.size === 1;
// One lane alone prints as it goes, unless asked to keep its output (CI
// asks, for the artifact a failure uploads).
const keeping = !alone || flag("logs").length > 0;
if (keeping) mkdirSync(logs, { recursive: true });

/**
 * Ports no other lane of this run is given: each picked by the system and
 * let go. Another process could take one before its stack binds it, but
 * the window is short.
 */
const handedOut = new Set<number>();
const freePort = (): number => {
  for (;;) {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data: () => undefined },
    });
    const { port } = listener;
    listener.stop(true);
    if (!handedOut.has(port)) {
      handedOut.add(port);
      return port;
    }
  }
};

interface Ended {
  readonly lane: Lanes.LaneName;
  readonly files: number;
  readonly code: number;
  readonly millis: number;
}

const children = new Set<ReturnType<typeof Bun.spawn>>();

/**
 * Where each lane's Workers with no port of their own are served from
 * (`ALCHEMY_DEV_PORT`, a patch of ours to `@alchemy.run/cloudflare`): a
 * block of `laneBlock` ports per lane, in a region this run picks, below
 * the system's ephemeral ports. Alchemy coordinates ports only within one
 * process, so lanes all starting at its default (1337) found it held by
 * another lane, and every Worker of theirs waited out a 3-second grace
 * window before moving on. A port taken anyway is still moved past.
 */
const laneBlock = 20;
const region = 20_000 + Math.floor(Math.random() * 100) * 200;
const devPortOf = (lane: Lanes.LaneName): number =>
  region + Lanes.names.indexOf(lane) * laneBlock;

/** One lane's `bun test`, its output passed through or kept. */
const runLane = async (
  lane: Lanes.LaneName,
  files: ReadonlyArray<string>,
): Promise<Ended> => {
  const startedAt = performance.now();
  const ports = Object.fromEntries(
    [
      "DURABLEHOOKS_DEV_INGEST_PORT",
      "DURABLEHOOKS_DEV_API_PORT",
      "DURABLEHOOKS_DEV_WEB_PORT",
      "DURABLEHOOKS_DEV_ADMIN_PORT",
    ].map((name) => [
      name,
      // Ports the shell names are taken for a lane run alone; lanes side
      // by side each need their own.
      (alone ? process.env[name] : undefined) ?? String(freePort()),
    ]),
  );
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      `--config=${folder}/bunfig.toml`,
      ...passed,
      ...files,
    ],
    {
      cwd: root,
      stdin: "ignore",
      stdout: keeping ? "pipe" : "inherit",
      stderr: keeping ? "pipe" : "inherit",
      env: {
        ...process.env,
        ...ports,
        ALCHEMY_DEV_PORT: String(devPortOf(lane)),
        DURABLEHOOKS_TEST_LANE: lane,
        DURABLEHOOKS_TEST_RUNNER: "1",
        DURABLEHOOKS_TEST_RUN: run,
      },
    },
  );
  children.add(child);
  let errors = "";
  if (keeping) {
    const log = Bun.file(join(logs, `${lane}.log`)).writer();
    const drain = async (stream: ReadableStream<Uint8Array>, keep: boolean) => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        void log.write(chunk);
        if (keep) errors += decoder.decode(chunk, { stream: true });
      }
    };
    await Promise.all([
      drain(child.stdout as ReadableStream<Uint8Array>, false),
      drain(child.stderr as ReadableStream<Uint8Array>, true),
    ]);
    await log.end();
  }
  const code = await child.exited;
  children.delete(child);
  const millis = Math.round(performance.now() - startedAt);
  if (keeping) {
    // Bun writes its results to stderr; the stack's own output is in the log.
    process.stderr.write(
      `\n── ${lane} (${files.length} files, ${(millis / 1000).toFixed(1)} s, ${code === 0 ? "passed" : "FAILED"}) ──\n${errors}`,
    );
  }
  return { lane, files: files.length, code, millis };
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
  });
}

/** How long each lane took last, for running the longest first. */
const timingsFile = flag("timings")[0] ?? `${folder}/timings.json`;
const lastTimings = await Bun.file(resolve(root, timingsFile))
  .json()
  .then(
    (read: { lanes?: Record<string, number> }) => read.lanes ?? {},
    () => ({}) as Record<string, number>,
  );

const startedAt = performance.now();
const mailsBefore = StageFiles.mails();
const queue = [...chosen.entries()].sort(
  ([a], [b]) => (lastTimings[b] ?? 0) - (lastTimings[a] ?? 0),
);
const ended: Array<Ended> = [];
try {
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        ended.push(await runLane(...next));
      }
    }),
  );
} finally {
  // Deepest first, so a folder is removed after the files in it.
  const mailed = [...StageFiles.mails()]
    .filter((path) => !mailsBefore.has(path))
    .sort((a, b) => b.length - a.length);
  for (const path of mailed) {
    rmSync(path, { recursive: true, force: true });
  }
}
const total = Math.round(performance.now() - startedAt);

if (keeping) {
  console.error(`\nIntegration lanes, at most ${concurrency} at once:`);
  for (const each of [...ended].sort((a, b) => b.millis - a.millis)) {
    console.error(
      `  ${each.code === 0 ? "pass" : "FAIL"}  ${each.lane.padEnd(14)} ${String(each.files).padStart(2)} files  ${(each.millis / 1000).toFixed(1).padStart(6)} s`,
    );
  }
  console.error(`  total ${(total / 1000).toFixed(1)} s; logs in ${logs}`);
}

if (args.includes("--update-timings")) {
  const file = Bun.file(resolve(root, timingsFile));
  const kept = (await file.exists())
    ? (((await file.json()) as { lanes?: Record<string, number> }).lanes ?? {})
    : {};
  const lanes: Record<string, number> = { ...kept };
  for (const each of ended) lanes[each.lane] = each.millis;
  const sorted = Object.fromEntries(
    Object.entries(lanes)
      .filter(([name]) => name in Lanes.lanes)
      .sort(([, a], [, b]) => b - a),
  );
  await Bun.write(
    file,
    `${JSON.stringify({ version: 2, lanes: sorted }, null, 2)}\n`,
  );
}

process.exitCode = Math.max(0, ...ended.map((each) => each.code));
