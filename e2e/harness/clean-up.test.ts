/**
 * The harness's own promises: whatever happens to a run, nothing it started
 * is left running, listening, or on disk.
 *
 * Each test starts its own Acme and stack, so they run whether or not the
 * world was built, and check from outside: the process table, the ports,
 * and what was added to `.alchemy/`.
 */
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Clock, Effect, Fiber, Option } from "effect";
import { Acme } from "../support/Acme.ts";
import { eventually, holds } from "../support/Eventually.ts";
import { harnessTest } from "../support/Journey.ts";
import * as LocalStack from "../support/LocalStack.ts";
import * as ProcessTable from "../support/ProcessTable.ts";
import * as Reaper from "../support/Reaper.ts";
import * as Repository from "../support/Repository.ts";
import * as StageFiles from "../../test/support/StageFiles.ts";
import * as Supervised from "../support/Supervised.ts";
import * as Leftovers from "./Leftovers.ts";

const fixture = (name: string) =>
  join(Repository.root, "e2e/harness/fixtures", name);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

harnessTest(
  "a stack started and released leaves no process, open port or file",
  Effect.gen(function* () {
    const before = yield* StageFiles.listing;
    const seen = yield* Effect.gen(function* () {
      const stack = yield* LocalStack.start({ signIn: false });
      const local = Option.getOrThrow(stack.local);
      const listed = yield* Leftovers.entryFor(local.stage);
      const footprint = yield* StageFiles.footprint(local.stage);
      // While it runs, there is something to clean up.
      expect(listed?.entry.processes.length ?? 0).toBeGreaterThan(3);
      expect(footprint.length).toBeGreaterThan(5);
      return {
        stage: local.stage,
        ports: [local.ingestPort, local.apiPort],
        recorded: listed?.entry.processes ?? [],
        footprint,
      };
    }).pipe(Effect.scoped, Effect.provide(Acme.local));

    expect(yield* Leftovers.gather({ ...seen, before })).toEqual(
      Leftovers.none,
    );
    expect(seen.footprint.filter((path) => existsSync(path))).toEqual([]);
    expect(yield* Leftovers.entryFor(seen.stage)).toBeUndefined();
  }),
  { timeout: 240_000 },
);

harnessTest(
  "a stack whose scope is interrupted while it starts leaves the same nothing",
  Effect.gen(function* () {
    const before = yield* StageFiles.listing;
    const stagesBefore = new Set(
      (yield* Leftovers.entries).flatMap(({ entry }) =>
        entry.stage === null ? [] : [entry.stage],
      ),
    );
    const starting = yield* Effect.forkChild(
      LocalStack.start({ signIn: false }).pipe(
        Effect.scoped,
        Effect.provide(Acme.local),
      ),
    );

    // Part-way: Alchemy has begun creating the stage, workerd is running,
    // and nothing is ready yet.
    const listed = yield* eventually(
      Effect.flatMap(Leftovers.entries, (all) => {
        const mine = all.find(
          ({ entry }) => entry.stage !== null && !stagesBefore.has(entry.stage),
        );
        return holds(
          "the stack to be part-way through starting",
          mine,
          (found) =>
            found !== undefined &&
            found.entry.processes.some((p) => p.command.includes("workerd")) &&
            existsSync(
              join(
                Repository.alchemy,
                "state/Durablehooks",
                found.entry.stage ?? "",
              ),
            ),
        );
      }),
      { what: "the stack to start starting", within: "2 minutes" },
    );
    const stage = listed?.entry.stage ?? "";
    const recorded = (yield* Leftovers.entryFor(stage))?.entry.processes ?? [];
    expect(starting.pollUnsafe()).toBeUndefined();

    const interruptedAt = yield* Clock.currentTimeMillis;
    yield* Fiber.interrupt(starting);
    const stoppedIn = (yield* Clock.currentTimeMillis) - interruptedAt;

    expect(
      yield* Leftovers.gather({
        stage,
        ports: listed?.entry.ports ?? [],
        recorded,
        before,
      }),
    ).toEqual(Leftovers.none);
    expect(yield* Leftovers.entryFor(stage)).toBeUndefined();
    expect(stoppedIn).toBeLessThan(30_000);
  }),
  { timeout: 240_000 },
);

harnessTest(
  "a runner killed with SIGKILL is cleaned up after by the reaper",
  Effect.gen(function* () {
    const before = yield* StageFiles.listing;
    const runner = yield* Supervised.start({
      name: "abandoned runner",
      command: process.execPath,
      args: [fixture("abandoned-run.ts")],
      cwd: Repository.root,
      env: Supervised.scrubbedEnvironment({}),
      marker: fixture("abandoned-run.ts"),
    });
    const ready = yield* runner.line(/^READY (\S+) (\d+) (\d+)/, "4 minutes");
    const [, stage = "", ingest = "0", api = "0"] = ready;

    // Everything the runner had listed, while it was alive to list it.
    const theirs = (yield* Leftovers.entries).filter(
      ({ entry }) => entry.runner.pid === runner.pid,
    );
    const recorded = theirs.flatMap(({ entry }) => entry.processes);
    const ports = theirs.flatMap(({ entry }) => entry.ports);
    expect(theirs.map(({ entry }) => entry.stage)).toContain(stage);
    expect(ports).toContain(Number(ingest));
    expect(ports).toContain(Number(api));

    process.kill(runner.pid, "SIGKILL");
    expect(yield* runner.exited).toBeNull();

    // Its finalizers never ran: what it started is still there.
    const orphans = yield* ProcessTable.snapshot;
    expect(orphans.some((p) => p.command.includes(`--stage ${stage}`))).toBe(
      true,
    );
    expect((yield* StageFiles.footprint(stage)).length).toBeGreaterThan(5);

    const theirDirectory = theirs[0]?.entry.runDirectory ?? "";
    expect(existsSync(theirDirectory)).toBe(true);

    const reaped = yield* Reaper.reap();
    expect(reaped.map((one) => one.name)).toContain(`alchemy dev ${stage}`);

    expect(yield* Leftovers.gather({ stage, ports, recorded, before })).toEqual(
      Leftovers.none,
    );
    expect(
      (yield* Leftovers.entries).filter(
        ({ entry }) => entry.runner.pid === runner.pid,
      ),
    ).toEqual([]);
    expect(existsSync(theirDirectory)).toBe(false);
  }),
  { timeout: 300_000 },
);

harnessTest(
  "a runner killed before it started anything leaves no temporary directory",
  Effect.gen(function* () {
    const runner = yield* Supervised.start({
      name: "idle runner",
      command: process.execPath,
      args: [fixture("idle-run.ts")],
      cwd: Repository.root,
      env: Supervised.scrubbedEnvironment({}),
      marker: fixture("idle-run.ts"),
    });
    const [, directory = ""] = yield* runner.line(/^READY (\S+)/, "30 seconds");
    expect(existsSync(directory)).toBe(true);
    // The directory is listed from the moment it exists.
    const listed = (yield* Leftovers.entries).filter(
      ({ entry }) => entry.runner.pid === runner.pid,
    );
    expect(listed.map(({ entry }) => entry.runDirectory)).toEqual([directory]);

    process.kill(runner.pid, "SIGKILL");
    expect(yield* runner.exited).toBeNull();
    expect(existsSync(directory)).toBe(true);

    yield* Reaper.reap();
    expect(existsSync(directory)).toBe(false);
    expect(
      (yield* Leftovers.entries).filter(
        ({ entry }) => entry.runner.pid === runner.pid,
      ),
    ).toEqual([]);
  }),
  { timeout: 60_000 },
);

harnessTest(
  "a stack that cannot start fails quickly, with the end of its output",
  Effect.gen(function* () {
    const before = yield* StageFiles.listing;
    const startedAt = yield* Clock.currentTimeMillis;
    const failure = yield* LocalStack.start({
      signIn: false,
      // The ingest Worker reads its port as a number, and planning fails.
      env: { DURABLEHOOKS_DEV_INGEST_PORT: "not-a-port" },
    }).pipe(Effect.scoped, Effect.provide(Acme.local), Effect.flip);
    const tookMs = (yield* Clock.currentTimeMillis) - startedAt;

    expect(failure._tag).toBe("StackNotReady");
    expect(failure.message).toContain("alchemy dev could not start the stack");
    expect(failure.message).toContain("DURABLEHOOKS_DEV_INGEST_PORT");
    expect(tookMs).toBeLessThan(30_000);
    expect(
      yield* Leftovers.gather({
        stage: failure.stage,
        ports: [],
        recorded: [],
        before,
      }),
    ).toEqual(Leftovers.none);
  }),
  { timeout: 120_000 },
);

harnessTest(
  "the supervisor stops a process that ignores the polite signal, and its children",
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const pids = yield* Effect.gen(function* () {
      const stubborn = yield* Supervised.start({
        name: "stubborn",
        command: process.execPath,
        args: [fixture("stubborn.ts")],
        cwd: Repository.root,
        env: Supervised.scrubbedEnvironment({}),
        marker: fixture("stubborn.ts"),
        grace: "1 second",
      });
      const [, parent = "0", child = "0"] = yield* stubborn.line(
        /^parent (\d+) child (\d+)/,
        "20 seconds",
      );
      yield* stubborn.line(/^child waiting/, "20 seconds");
      // The child is in a group of its own, out of reach of a group kill.
      const table = yield* ProcessTable.snapshot;
      const childInfo = table.find((p) => p.pid === Number(child));
      expect(childInfo?.pgid).toBe(Number(child));
      return {
        parent: Number(parent),
        child: Number(child),
        entry: stubborn.ledger.file,
      };
    }).pipe(Effect.scoped);
    const tookMs = (yield* Clock.currentTimeMillis) - startedAt;

    expect(alive(pids.parent)).toBe(false);
    expect(alive(pids.child)).toBe(false);
    expect(existsSync(pids.entry)).toBe(false);
    // It was asked, given its grace, and then made to stop.
    expect(tookMs).toBeGreaterThan(1_000);
  }),
  { timeout: 60_000 },
);
