/**
 * The machine's process table, and stopping a whole process tree.
 *
 * `alchemy dev` starts a supervisor, a child that runs the stack, a sidecar
 * in a process group of its own, and `workerd` processes under the sidecar.
 * A child can outlive its parent and be re-parented to `init`, which hides
 * it from a walk by parent. So a tree here is everything reachable from its
 * roots by parent *or* by process group: an orphan keeps the group of the
 * process that started it. A process group's number is not reused while any
 * member is alive, so following groups cannot reach a stranger.
 *
 * A process is identified by its pid *and* its start time, so a pid reused
 * after one of ours exited is never mistaken for it.
 */
import { Duration, Effect, Schedule, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  /** As `ps` prints it: `Fri Nov 27 18:59:06 2026`. */
  readonly startedAt: string;
  readonly command: string;
}

/** A process as recorded: enough to find it again, and only it. */
export const Recorded = Schema.Struct({
  pid: Schema.Int,
  pgid: Schema.Int,
  startedAt: Schema.String,
  command: Schema.String,
});
export type Recorded = typeof Recorded.Type;

export class ProcessesSurvived extends Schema.TaggedError<ProcessesSurvived>()(
  "ProcessesSurvived",
  { survivors: Schema.Array(Recorded) },
) {
  override get message() {
    return `These processes were still running after SIGKILL:\n${this.survivors
      .map((p) => `  ${p.pid}  ${p.command}`)
      .join("\n")}`;
  }
}

const line =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;

const psArguments = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,lstart=,args="];

/** Every process on the machine, now. */
export const snapshot: Effect.Effect<
  ReadonlyArray<ProcessInfo>,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* spawner
    .string(
      ChildProcess.make(
        "ps",
        psArguments,
        // `ps` must not be signalled as part of anything we stop.
        { detached: false, env: { LC_ALL: "C" }, extendEnv: true },
      ),
    )
    .pipe(Effect.orDie);
  return parse(output);
});

/**
 * The same table, read synchronously: only for the `exit` handler, which
 * cannot wait for anything.
 */
export const snapshotSync = (): ReadonlyArray<ProcessInfo> =>
  parse(
    Bun.spawnSync(["ps", ...psArguments], {
      env: { ...process.env, LC_ALL: "C" },
    }).stdout.toString(),
  );

const parse = (output: string): ReadonlyArray<ProcessInfo> => {
  const processes: Array<ProcessInfo> = [];
  for (const row of output.split("\n")) {
    const match = line.exec(row);
    if (match !== null) {
      processes.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        pgid: Number(match[3]),
        startedAt: (match[4] ?? "").replace(/\s+/g, " "),
        command: match[5] ?? "",
      });
    }
  }
  return processes;
};

/** When a process started, from the `ps` text, in epoch milliseconds. */
export const startedAtMillis = (startedAt: string): number =>
  new Date(startedAt).getTime();

export const record = (process: ProcessInfo): Recorded => ({
  pid: process.pid,
  pgid: process.pgid,
  startedAt: process.startedAt,
  command: process.command,
});

/** The same process as one recorded earlier, if it is still running. */
export const sameAs = (
  table: ReadonlyArray<ProcessInfo>,
  recorded: Pick<Recorded, "pid" | "startedAt">,
): ProcessInfo | undefined =>
  table.find(
    (process) =>
      process.pid === recorded.pid && process.startedAt === recorded.startedAt,
  );

/** This test process's own entry, so the reaper can tell when it is gone. */
export const self = Effect.map(snapshot, (table) => {
  const found = table.find((process) => process.pid === globalThis.process.pid);
  return found === undefined ? undefined : record(found);
});

/**
 * The roots and everything below them, by parent or by process group. The
 * caller's own group is never followed, so a root that shares it cannot
 * pull in the test runner.
 */
export const tree = (
  table: ReadonlyArray<ProcessInfo>,
  roots: ReadonlyArray<number>,
): ReadonlyArray<ProcessInfo> => {
  const own = table.find((process) => process.pid === globalThis.process.pid);
  const members = new Set(
    roots.filter((pid) => table.some((process) => process.pid === pid)),
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const process of table) {
      if (members.has(process.pid) || process.pid === globalThis.process.pid) {
        continue;
      }
      const byParent = members.has(process.ppid);
      const byGroup = members.has(process.pgid) && process.pgid !== own?.pgid;
      if (byParent || byGroup) {
        members.add(process.pid);
        grew = true;
      }
    }
  }
  return table.filter((process) => members.has(process.pid));
};

const signal = (pid: number, name: NodeJS.Signals) =>
  Effect.sync(() => {
    try {
      globalThis.process.kill(pid, name);
    } catch {
      // Already gone, which is what we want.
    }
  });

/** Signals a process, and its whole group when it leads one. */
const signalProcess = (process: ProcessInfo, name: NodeJS.Signals) =>
  process.pgid === process.pid
    ? Effect.andThen(signal(-process.pid, name), signal(process.pid, name))
    : signal(process.pid, name);

/** Which of these are still running, by pid and start time. */
const alive = (members: ReadonlyArray<ProcessInfo>) =>
  Effect.map(snapshot, (table) =>
    members.filter((member) => sameAs(table, member) !== undefined),
  );

/** Waits up to `limit` for every one of these to exit. */
const awaitGone = (
  members: ReadonlyArray<ProcessInfo>,
  limit: Duration.Input,
) =>
  alive(members).pipe(
    Effect.repeat({
      until: (left) => left.length === 0,
      schedule: Schedule.spaced("100 millis"),
    }),
    Effect.timeoutOption(limit),
    Effect.andThen(alive(members)),
  );

export interface StopOptions {
  /** Asked first, of the roots only: what a person's Ctrl-C sends. */
  readonly polite?: NodeJS.Signals;
  /** How long the roots get to shut their own children down. */
  readonly grace?: Duration.Input;
}

/**
 * Stops the roots and every process below them. The tree is collected
 * before anything is signalled, and again while the roots shut down, so a
 * child that is re-parented or started late is still found. The roots are
 * asked politely and given `grace`; whatever is left gets SIGTERM, then
 * SIGKILL. Fails if anything is still running after that.
 */
export const stop = Effect.fn("ProcessTable.stop")(function* (
  roots: ReadonlyArray<number>,
  options: StopOptions = {},
) {
  const known = new Map<number, ProcessInfo>();
  const collect = Effect.map(snapshot, (table) => {
    for (const process of tree(table, roots)) {
      known.set(process.pid, process);
    }
    // Only members still running as themselves: a pid that exited and was
    // reused must not lead anywhere.
    const stillOurs = [...known.values()]
      .filter((member) => sameAs(table, member) !== undefined)
      .map((member) => member.pid);
    for (const process of tree(table, stillOurs)) {
      known.set(process.pid, process);
    }
    return [...known.values()];
  });

  const before = yield* collect;
  const rootProcesses = before.filter((process) => roots.includes(process.pid));
  yield* Effect.forEach(rootProcesses, (root) =>
    signalProcess(root, options.polite ?? "SIGINT"),
  );

  // Keep collecting while the roots shut down: a late child is still ours.
  yield* collect.pipe(
    Effect.flatMap((members) =>
      alive(members.filter((m) => roots.includes(m.pid))),
    ),
    Effect.repeat({
      until: (left) => left.length === 0,
      schedule: Schedule.spaced("100 millis"),
    }),
    Effect.timeoutOption(options.grace ?? "10 seconds"),
  );
  const members = yield* collect;

  // Children of a root that stopped cleanly usually follow within moments.
  let left = yield* awaitGone(members, "2 seconds");
  if (left.length > 0) {
    yield* Effect.forEach(left, (process) => signalProcess(process, "SIGTERM"));
    left = yield* awaitGone(left, "3 seconds");
  }
  if (left.length > 0) {
    yield* Effect.forEach(left, (process) => signalProcess(process, "SIGKILL"));
    left = yield* awaitGone(left, "2 seconds");
  }
  if (left.length > 0) {
    return yield* new ProcessesSurvived({ survivors: left.map(record) });
  }
  return members.map(record);
});
