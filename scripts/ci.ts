/**
 * `bun run ci`: CI's jobs on this machine, for when there is no hosted
 * runner to run them (the Actions minutes are spent) or before pushing.
 *
 *   bun run ci                    # every job, three at a time
 *   bun run ci checks e2e-local   # some
 *   bun run ci --jobs 2           # at most two at once
 *   bun run ci --stacks 2         # two jobs that start stacks at once
 *   bun run ci --keep             # leave the checkouts it made, to look in
 *
 * It tests a commit, as CI does: HEAD, checked out clean into a worktree
 * per job under `/tmp`, as CI gives each job a runner of its own: the
 * stacks' state in `.alchemy/` is a checkout's, and the harness fails on
 * what another job left there. Uncommitted changes are not in them, and
 * it says so. A checkout's path is short on purpose: under a T3
 * worktree's, Alchemy's file watchers pass the 10,240 descriptors after
 * which Bun on macOS cannot spawn workerd, and every stack fails to
 * start. Apart from the checkouts it changes nothing of yours, so a
 * `bun run dev` beside it keeps running: every stack it starts picks free
 * ports.
 *
 * The jobs that start stacks run one at a time unless told otherwise
 * (`--stacks`), beside Checks: on a laptop, three at once took a stack
 * from five seconds to start to three minutes, and its tests timed out.
 *
 * Every step runs in the flake's shell of its checkout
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
  /** Whether it starts stacks of the service, and so takes a stack slot. */
  readonly stacks: boolean;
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
    stacks: false,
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
    stacks: true,
    // One process, every file: on one machine the files run one after
    // another (they share a stage), which CI splits across four runners.
    steps: [{ name: "Integration tests", run: "bun run test:integration" }],
  },
  ...(["local", "hosted"] as const).map((half): Job => ({
    id: `e2e-${half}`,
    mirrors: "e2e",
    needs: ["checks"],
    stacks: true,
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
    stacks: true,
    steps: [{ name: "Harness tests", run: "bun run test:harness" }],
  },
];

export type State = "waiting" | "running" | "passed" | "failed" | "skipped";

export type Slots = {
  /** Jobs at once. */
  readonly jobs: number;
  /** Of those, jobs that start stacks. */
  readonly stacks: number;
};

/**
 * What to do next, given each job's state: the jobs to skip, since a job
 * they need did not pass, and the jobs to start, in the order given, while
 * fewer than `slots.jobs` run and fewer than `slots.stacks` start stacks.
 */
export const next = (
  all: ReadonlyArray<Job>,
  states: ReadonlyMap<string, State>,
  slots: Slots,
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
  const running = all.filter((job) => states.get(job.id) === "running");
  let jobs = slots.jobs - running.length;
  let stacks = slots.stacks - running.filter((job) => job.stacks).length;
  const start: Array<Job> = [];
  for (const job of waiting) {
    if (jobs <= 0) break;
    if (skip.includes(job)) continue;
    if (!job.needs.every((need) => states.get(need) === "passed")) continue;
    if (job.stacks && stacks <= 0) continue;
    start.push(job);
    jobs -= 1;
    if (job.stacks) stacks -= 1;
  }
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

/** A flag's whole-number value, or its default. */
const count = (
  args: ReadonlyArray<string>,
  flag: string,
  otherwise: number,
): number => {
  const at = args.indexOf(flag);
  if (at === -1) return otherwise;
  const value = Number(args[at + 1]);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${flag} takes a whole number, 1 or more`);
  }
  return value;
};

const main = async () => {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const slots: Slots = {
    jobs: count(args, "--jobs", 3),
    stacks: count(args, "--stacks", 1),
  };
  const ids = args.filter(
    (arg, i) =>
      !arg.startsWith("--") &&
      !["--jobs", "--stacks"].includes(args[i - 1] ?? ""),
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
  const checkoutOf = (job: Job) =>
    `/tmp/dhci-${short}-${stamp.slice(11, 19)}-${job.id}`;
  const logs = join(
    process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"),
    "durablehooks",
    "ci",
    `${stamp}-${short}`,
  );
  mkdirSync(logs, { recursive: true });

  console.log(
    `ci: ${short} (HEAD), ${run.length} jobs, ${slots.jobs} at a time, ${slots.stacks} starting stacks`,
  );
  if (dirty !== "") {
    console.log(
      `ci: ${dirty.split("\n").length} uncommitted changes are not in it; commit them to test them`,
    );
  }
  console.log(`ci: logs in ${logs}`);

  const checkouts = new Set<string>();
  const children = new Set<ReturnType<typeof Bun.spawn>>();
  let stopping = false;
  const cleanUp = async () => {
    for (const checkout of checkouts) {
      if (keep) {
        console.log(
          `ci: kept ${checkout}; remove it with git worktree remove --force ${checkout}`,
        );
        continue;
      }
      await $`git -C ${root} worktree remove --force ${checkout}`
        .nothrow()
        .quiet();
      rmSync(checkout, { recursive: true, force: true });
    }
  };
  // Ctrl-C reaches every child (they share the terminal's process group),
  // and each stops its stacks; this waits for them, then removes the
  // checkouts. Anything else that ends this run is passed on to them.
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`\nci: stopping (${signal})`);
    if (signal !== "SIGINT") for (const child of children) child.kill(signal);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  /** One command in the flake's shell of a checkout, its output appended to `log`. */
  const inShell = async (
    checkout: string,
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
  const states = new Map<string, State>(run.map((job) => [job.id, "waiting"]));
  const times = new Map<string, number>();

  const runJob = async (job: Job): Promise<void> => {
    const log = join(logs, `${job.id}.log`);
    const tmp = join(logs, job.id);
    mkdirSync(tmp, { recursive: true });
    const checkout = checkoutOf(job);
    const begun = performance.now();
    console.log(`▶ ${job.id}`);
    const failed: Array<string> = [];
    const added =
      await $`git -C ${root} worktree add --detach --quiet ${checkout} ${sha}`
        .nothrow()
        .quiet();
    if (added.exitCode === 0) checkouts.add(checkout);
    else failed.push(`Checkout: ${added.stderr.toString().trim()}`);
    // CI's setup: the flake's shell, then the workspace's packages, which
    // Bun links from its cache, so a checkout of its own costs seconds.
    const steps: ReadonlyArray<Step> =
      failed.length > 0
        ? []
        : [
            { name: "Install", run: "bun install --frozen-lockfile" },
            ...job.steps,
          ];
    for (const step of steps) {
      if (stopping) {
        failed.push(step.name);
        break;
      }
      const code = await inShell(
        checkout,
        `echo "::: ${step.name}: ${step.run}"\n${step.run}`,
        log,
        { TMPDIR: tmp, ...step.env },
      );
      if (code !== 0) failed.push(step.name);
      // Without its packages no other step means anything.
      if (code !== 0 && step.name === "Install") break;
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
