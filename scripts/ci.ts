/**
 * `bun run ci`: CI's jobs on this machine, for when there is no hosted
 * runner to run them (the Actions minutes are spent) or before pushing.
 *
 *   bun run ci                    # every job, three at a time
 *   bun run ci checks e2e-local   # some
 *   bun run ci --jobs 2           # at most two at once
 *   bun run ci --keep             # leave the checkout it made, to look in
 *
 * It tests a commit, as CI does: HEAD, checked out clean into a worktree
 * of its own under `/tmp`. Uncommitted changes are not in it, and it says
 * so. The checkout is shallow on purpose: under a T3 worktree's path,
 * Alchemy's file watchers pass the 10,240 descriptors after which Bun on
 * macOS cannot spawn workerd, and every stack fails to start. Apart from
 * the checkout it changes nothing of yours, so a `bun run dev` beside it
 * keeps running: every stack it starts picks free ports.
 *
 * Every step runs in the flake's shell of that checkout
 * (`nix develop <checkout> --command`), as CI's Checks job does, so the
 * tools are the ones `flake.nix` pins. The jobs are `ci.yml`'s
 * (`scripts/test/ci.test.ts` fails when a job there has no counterpart
 * here): the same commands, the same order, the end-to-end and harness
 * jobs only once Checks has passed, and every step of Checks run even
 * when one before it failed. The formal models are the flake's check, so
 * models this machine already checked are not checked again. What ran
 * where is in one log per job, kept under `~/.cache/durablehooks/ci/`,
 * which a failed end-to-end job's run directory joins (its `TMPDIR`).
 */
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

export type Step = {
  readonly name: string;
  readonly run: string;
  readonly env?: Readonly<Record<string, string>>;
};

export type Job = {
  readonly id: string;
  /** The job of `ci.yml` this one is (a matrix's halves name the same). */
  readonly mirrors: string;
  /** Jobs that must have passed before this one starts. */
  readonly needs: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<Step>;
};

/** The formal models, as `.github/actions/formal` runs them. */
const formal =
  'nix build ".#checks.$(nix eval --impure --raw --expr builtins.currentSystem).formal" --no-link --print-build-logs';

export const jobs: ReadonlyArray<Job> = [
  {
    id: "checks",
    mirrors: "checks",
    needs: [],
    steps: [
      { name: "Format", run: "bun fmt --check" },
      { name: "Lint", run: "bun lint" },
      { name: "Typecheck", run: "bun check" },
      { name: "Unit tests", run: "bun run test" },
      { name: "Formal models", run: formal },
    ],
  },
  {
    id: "integration",
    mirrors: "integration",
    needs: [],
    // One process, every file: on one machine the files run one after
    // another (they share a stage), which CI splits across four runners.
    steps: [{ name: "Integration tests", run: "bun run test:integration" }],
  },
  ...(["local", "hosted"] as const).map((half): Job => ({
    id: `e2e-${half}`,
    mirrors: "e2e",
    needs: ["checks"],
    steps: [
      {
        name: "End-to-end journeys",
        run: `bun run test:e2e e2e/journeys/${half}`,
        env: { DURABLEHOOKS_E2E_REQUIRE_CHROME: "1" },
      },
    ],
  })),
  {
    id: "harness",
    mirrors: "harness",
    needs: ["checks"],
    steps: [{ name: "Harness tests", run: "bun run test:harness" }],
  },
];

export type State = "waiting" | "running" | "passed" | "failed" | "skipped";

/**
 * What to do next, given each job's state: the jobs to skip, since a job
 * they need did not pass, and the jobs to start, in the order given, while
 * fewer than `slots` run.
 */
export const next = (
  all: ReadonlyArray<Job>,
  states: ReadonlyMap<string, State>,
  slots: number,
): {
  readonly start: ReadonlyArray<Job>;
  readonly skip: ReadonlyArray<Job>;
} => {
  const waiting = all.filter((job) => states.get(job.id) === "waiting");
  const skip = waiting.filter((job) =>
    job.needs.some((need) => {
      const state = states.get(need);
      return state === "failed" || state === "skipped";
    }),
  );
  const running = [...states.values()].filter((s) => s === "running").length;
  const start = waiting
    .filter((job) => !skip.includes(job))
    .filter((job) => job.needs.every((need) => states.get(need) === "passed"))
    .slice(0, Math.max(0, slots - running));
  return { start, skip };
};

/**
 * The jobs asked for, by id, with what they need that was not asked for
 * taken as passed: `bun run ci e2e-local` runs the journeys alone.
 */
export const chosen = (ids: ReadonlyArray<string>): ReadonlyArray<Job> => {
  if (ids.length === 0) return jobs;
  const unknown = ids.filter((id) => !jobs.some((job) => job.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `no job ${unknown.join(", ")}: the jobs are ${jobs.map((job) => job.id).join(", ")}`,
    );
  }
  return jobs
    .filter((job) => ids.includes(job.id))
    .map((job) => ({
      ...job,
      needs: job.needs.filter((n) => ids.includes(n)),
    }));
};

const seconds = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60
    ? `${s}s`
    : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

const tail = (path: string, lines: number): string =>
  readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");

/** The variables that would point a stack at a person's ports. */
const environment = (): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("DURABLEHOOKS_DEV_") && name !== "IN_NIX_SHELL",
    ),
  );

const main = async () => {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const at = args.indexOf("--jobs");
  const slots = at === -1 ? 3 : Number(args[at + 1]);
  if (!Number.isInteger(slots) || slots < 1) {
    throw new Error("--jobs takes a whole number, 1 or more");
  }
  const ids = args.filter(
    (arg, i) => !arg.startsWith("--") && !(at !== -1 && i === at + 1),
  );
  const run = chosen(ids);

  if ((await $`nix --version`.nothrow().quiet()).exitCode !== 0) {
    throw new Error(
      "bun run ci runs every step in the flake's shell, and needs Nix (CONTRIBUTING.md)",
    );
  }

  const root = (await $`git rev-parse --show-toplevel`.text()).trim();
  const sha = (await $`git -C ${root} rev-parse HEAD`.text()).trim();
  const short = sha.slice(0, 7);
  const dirty = (await $`git -C ${root} status --porcelain`.text()).trim();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const checkout = `/tmp/dhci-${short}-${stamp.slice(11, 19)}`;
  const logs = join(
    process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"),
    "durablehooks",
    "ci",
    `${stamp}-${short}`,
  );
  mkdirSync(logs, { recursive: true });

  console.log(`ci: ${short} (HEAD), ${run.length} jobs, ${slots} at a time`);
  if (dirty !== "") {
    console.log(
      `ci: ${dirty.split("\n").length} uncommitted changes are not in it; commit them to test them`,
    );
  }
  console.log(`ci: logs in ${logs}`);

  await $`git -C ${root} worktree add --detach --quiet ${checkout} ${sha}`.quiet();
  const children = new Set<ReturnType<typeof Bun.spawn>>();
  let stopping = false;
  const cleanUp = async () => {
    if (keep) {
      console.log(
        `ci: kept ${checkout}; remove it with git worktree remove --force ${checkout}`,
      );
      return;
    }
    await $`git -C ${root} worktree remove --force ${checkout}`
      .nothrow()
      .quiet();
    rmSync(checkout, { recursive: true, force: true });
  };
  // Ctrl-C reaches every child (they share the terminal's process group),
  // and each stops its stacks; this waits for them, then removes the
  // checkout. Anything else that ends this run is passed on to them.
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`\nci: stopping (${signal})`);
    if (signal !== "SIGINT") for (const child of children) child.kill(signal);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  /** One command in the flake's shell of the checkout, its output appended to `log`. */
  const inShell = async (
    command: string,
    log: string,
    env: Readonly<Record<string, string>>,
  ): Promise<number> => {
    const fd = openSync(log, "a");
    try {
      const child = Bun.spawn(
        [
          "nix",
          "develop",
          checkout,
          "--command",
          "bash",
          "-eo",
          "pipefail",
          "-c",
          command,
        ],
        {
          cwd: checkout,
          env: { ...environment(), CI: "1", ...env },
          stdin: "ignore",
          stdout: fd,
          stderr: fd,
        },
      );
      children.add(child);
      const code = await child.exited;
      children.delete(child);
      return code;
    } finally {
      closeSync(fd);
    }
  };

  const started = performance.now();
  const setupLog = join(logs, "setup.log");
  console.log("▶ setup: the flake's shell and bun install");
  const setup = await inShell("bun install --frozen-lockfile", setupLog, {});
  if (setup !== 0) {
    console.error(`✗ setup\n${tail(setupLog, 30)}`);
    await cleanUp();
    process.exit(1);
  }

  const states = new Map<string, State>(run.map((job) => [job.id, "waiting"]));
  const times = new Map<string, number>();

  const runJob = async (job: Job): Promise<void> => {
    const log = join(logs, `${job.id}.log`);
    const tmp = join(logs, job.id);
    mkdirSync(tmp, { recursive: true });
    const begun = performance.now();
    console.log(`▶ ${job.id}`);
    const failed: Array<string> = [];
    for (const step of job.steps) {
      if (stopping) {
        failed.push(step.name);
        break;
      }
      const code = await inShell(
        `echo "::: ${step.name}: ${step.run}"\n${step.run}`,
        log,
        { TMPDIR: tmp, ...step.env },
      );
      if (code !== 0) failed.push(step.name);
    }
    times.set(job.id, performance.now() - begun);
    states.set(job.id, failed.length === 0 ? "passed" : "failed");
    const took = seconds(times.get(job.id)!);
    if (failed.length === 0) {
      console.log(`✓ ${job.id} ${took}`);
    } else {
      console.error(
        `✗ ${job.id} ${took}: ${failed.join(", ")} (${log})\n${tail(log, 30)}\n`,
      );
    }
  };

  // Starts what may start, and again each time a job ends, until none waits.
  await new Promise<void>((done) => {
    const schedule = () => {
      if (stopping) {
        for (const [id, state] of states)
          if (state === "waiting") states.set(id, "skipped");
      }
      // A skip can make another job's need fail, so skip until none is left.
      for (let skip = next(run, states, slots).skip; skip.length > 0;) {
        for (const job of skip) {
          states.set(job.id, "skipped");
          console.log(
            `- ${job.id}: skipped, as ${job.needs.join(", ")} did not pass`,
          );
        }
        skip = next(run, states, slots).skip;
      }
      for (const job of next(run, states, slots).start) {
        states.set(job.id, "running");
        void runJob(job).then(schedule);
      }
      if (![...states.values()].some((s) => s === "waiting" || s === "running"))
        done();
    };
    schedule();
  });

  await cleanUp();
  const results = run.map((job) => {
    const state = states.get(job.id)!;
    const mark = state === "passed" ? "✓" : state === "failed" ? "✗" : "-";
    const took = times.has(job.id) ? seconds(times.get(job.id)!) : "";
    return `  ${mark} ${job.id.padEnd(12)} ${state.padEnd(8)} ${took}`;
  });
  console.log(
    `\nci: ${short} in ${seconds(performance.now() - started)}\n${results.join("\n")}`,
  );
  process.exit([...states.values()].every((s) => s === "passed") ? 0 : 1);
};

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(
      `ci: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
