/**
 * A subprocess whose whole lifetime is a scope.
 *
 * Starting one spawns it in a process group of its own (so a Ctrl-C at the
 * terminal reaches the test runner, not it), records it in the `Ledger`,
 * and copies its stdout and stderr, line by line, to a log file in the run
 * directory and to memory. Closing the scope, however it closes (success,
 * failure, a timeout, an interrupt), stops its whole tree with
 * `ProcessTable.stop`: the polite signal first, then SIGTERM, then SIGKILL.
 *
 * It is built on `ChildProcessSpawner` from `effect/process`, as
 * `apps/cli/src/Browser.ts` is. That spawner already kills the child's own
 * process group when its scope closes; the tree stop runs first, because
 * `alchemy dev` puts its sidecar in a different group and that kill alone
 * would leave it running.
 *
 * Readiness is an Effect raced against the process exiting, so a process
 * that dies while starting fails at once, with the end of its output.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  type Scope,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type Handle, Ledger } from "./Ledger.ts";
import * as ProcessTable from "./ProcessTable.ts";
import { RunDirectory } from "./RunDirectory.ts";

/** The process ended before it was ready, or before what was awaited. */
export class ProcessExited extends Schema.TaggedError<ProcessExited>()(
  "ProcessExited",
  {
    name: Schema.String,
    code: Schema.NullOr(Schema.Number),
    waitingFor: Schema.String,
    tail: Schema.String,
  },
) {
  override get message() {
    return `${this.name} exited (code ${this.code ?? "none: killed by a signal"}) while waiting for ${this.waitingFor}. The end of its output:\n${this.tail}`;
  }
}

/** The process kept running but never became ready. */
export class ProcessNotReady extends Schema.TaggedError<ProcessNotReady>()(
  "ProcessNotReady",
  {
    name: Schema.String,
    waitingFor: Schema.String,
    after: Schema.String,
    tail: Schema.String,
  },
) {
  override get message() {
    return `${this.name} was not ready (${this.waitingFor}) after ${this.after}. The end of its output:\n${this.tail}`;
  }
}

export interface Options {
  /** For people: what this is, in messages and the log file's name. */
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  /** The whole environment: nothing is inherited that is not here. */
  readonly env: Readonly<Record<string, string>>;
  /** Text in the command line that lets the reaper recognise the root. */
  readonly marker: string;
  /** `false` when the marker is not this run's alone (`Ledger.Entry`). */
  readonly uniqueMarker?: boolean;
  readonly stage?: string;
  readonly ports?: ReadonlyArray<number>;
  /** The signal a person would send. SIGINT, as Ctrl-C does, by default. */
  readonly polite?: NodeJS.Signals;
  /** How long the process gets to shut down after the polite signal. */
  readonly grace?: Duration.Input;
  /**
   * Clean-up that needs the tree stopped first, such as removing a stage's
   * files. It runs before the ledger entry is removed, so a run killed
   * during it still leaves the entry for the reaper.
   */
  readonly afterStop?: (entry: Handle) => Effect.Effect<void>;
}

export interface Supervised {
  readonly name: string;
  readonly pid: number;
  readonly logFile: string;
  /** The last lines it printed, stdout and stderr together. */
  readonly tail: (lines?: number) => Effect.Effect<string>;
  /** Everything it has printed so far, both streams in order. */
  readonly output: Effect.Effect<ReadonlyArray<string>>;
  /** What it has printed so far on one stream. */
  readonly outputOf: (stream: "stdout" | "stderr") => Effect.Effect<string>;
  /** The first line, printed so far or later, that matches. */
  readonly line: (
    pattern: RegExp,
    timeout: Duration.Input,
  ) => Effect.Effect<RegExpExecArray, ProcessExited | ProcessNotReady>;
  /** Waits until `check` succeeds, failing if the process exits first. */
  readonly ready: <A, E, R>(
    waitingFor: string,
    check: Effect.Effect<A, E, R>,
    timeout: Duration.Input,
  ) => Effect.Effect<A, E | ProcessExited | ProcessNotReady, R>;
  /**
   * Waits until it has printed nothing for `quiet` (at most `limit`): an
   * error is often several lines, and the first is not the useful one.
   */
  readonly settled: (
    quiet: Duration.Input,
    limit: Duration.Input,
  ) => Effect.Effect<void>;
  /** Its exit code once it has exited; `null` if a signal ended it. */
  readonly exited: Effect.Effect<number | null>;
  /** Like `exited`, once everything it printed has been read too. */
  readonly finished: Effect.Effect<number | null>;
  /** The ledger entry, so a caller can add what it learns (ports, stage). */
  readonly ledger: Handle;
}

/** Variables that would aim a child at something other than its test. */
export const scrubbedEnvironment = (
  extra: Readonly<Record<string, string>>,
): Record<string, string> => {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      !name.startsWith("DURABLEHOOKS_") &&
      name !== "ALCHEMY_STAGE" &&
      // Bun sets this for its test workers when run from a terminal, and
      // it beats NO_COLOR: a child would then colour what it prints, and
      // a journey comparing that text would fail only in a terminal.
      name !== "FORCE_COLOR" &&
      name !== "CLICOLOR_FORCE"
    ) {
      kept[name] = value;
    }
  }
  return { ...kept, NO_COLOR: "1", ...extra };
};

export const start = Effect.fn("Supervised.start")(function* (
  options: Options,
): Effect.fn.Return<
  Supervised,
  never,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | Ledger | RunDirectory
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const ledger = yield* Ledger;
  const run = yield* RunDirectory;
  const logFile = join(yield* run.directory(options.name), "output.log");
  yield* Effect.sync(() =>
    writeFileSync(logFile, `$ ${options.command} ${options.args.join(" ")}\n`),
  );

  const lines: Array<string> = [];
  const stdout: Array<string> = [];
  const stderr: Array<string> = [];
  const printed = yield* SubscriptionRef.make(0);
  const exited = yield* Deferred.make<number | null>();

  const entry = yield* ledger.open({
    name: options.name,
    marker: options.marker,
    uniqueMarker: options.uniqueMarker ?? true,
    stage: options.stage ?? null,
    ports: [...(options.ports ?? [])],
    processes: [],
  });

  // Spawning, starting the readers and registering the tree stop happen
  // together: an interrupt cannot land between them and leave a process
  // nobody will stop.
  const { handle, readers } = yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(options.command, [...options.args], {
            cwd: options.cwd,
            env: options.env,
            extendEnv: false,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            detached: true,
          }),
        )
        .pipe(Effect.orDie);

      const read = (
        stream: Stream.Stream<Uint8Array, unknown>,
        into: Array<string>,
      ) =>
        stream.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((text) =>
            Effect.andThen(
              Effect.sync(() => {
                lines.push(text);
                into.push(text);
                appendFileSync(logFile, `${text}\n`);
              }),
              SubscriptionRef.set(printed, lines.length),
            ),
          ),
          Effect.ignore,
          Effect.interruptible,
        );
      const readers = yield* Effect.forkScoped(
        Effect.all([read(handle.stdout, stdout), read(handle.stderr, stderr)], {
          concurrency: 2,
          discard: true,
        }),
      );
      yield* Effect.forkScoped(
        handle.exitCode.pipe(
          Effect.map((code): number | null => code),
          Effect.orElseSucceed(() => null),
          Effect.flatMap((code) => Deferred.succeed(exited, code)),
          Effect.interruptible,
        ),
      );

      yield* Effect.addFinalizer(() =>
        ProcessTable.stop([handle.pid], {
          ...(options.polite === undefined ? {} : { polite: options.polite }),
          ...(options.grace === undefined ? {} : { grace: options.grace }),
        }).pipe(
          // The output that explains a shutdown arrives during it.
          Effect.tap(() =>
            Fiber.join(readers).pipe(Effect.timeoutOption("2 seconds")),
          ),
          Effect.tap(() => options.afterStop?.(entry) ?? Effect.void),
          Effect.catchTag("ProcessesSurvived", (error) =>
            Effect.andThen(
              entry.abandon,
              Effect.logError(`${options.name}: ${error.message}`),
            ),
          ),
        ),
      );
      return { handle, readers };
    }),
  );

  // The ledger lists the tree as it grows, for a reaper after a SIGKILL.
  const remember = ProcessTable.snapshot.pipe(
    Effect.map((table) => ProcessTable.tree(table, [handle.pid])),
    Effect.flatMap((members) =>
      members.length === 0
        ? Effect.void
        : entry.update({
            processes: [
              ...members.filter((m) => m.pid === handle.pid),
              ...members.filter((m) => m.pid !== handle.pid),
            ].map(ProcessTable.record),
          }),
    ),
  );
  yield* remember;
  yield* Effect.forkScoped(
    remember.pipe(
      Effect.repeat(Schedule.spaced("1 second")),
      Effect.interruptible,
    ),
  );

  const tail = (count = 60) =>
    Effect.sync(() => lines.slice(-count).join("\n"));

  /** The tail once the readers have caught up with an exited process. */
  const finalTail = Fiber.join(readers).pipe(
    Effect.timeoutOption("1 second"),
    Effect.andThen(tail()),
  );

  const failOnExit = (waitingFor: string) =>
    Deferred.await(exited).pipe(
      Effect.flatMap((code) =>
        Effect.flatMap(finalTail, (text) =>
          Effect.fail(
            new ProcessExited({
              name: options.name,
              code,
              waitingFor,
              tail: text,
            }),
          ),
        ),
      ),
    );

  const ready = <A, E, R>(
    waitingFor: string,
    check: Effect.Effect<A, E, R>,
    timeout: Duration.Input,
  ) =>
    Effect.raceFirst(check, failOnExit(waitingFor)).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.flatMap(tail(), (text) =>
            Effect.fail(
              new ProcessNotReady({
                name: options.name,
                waitingFor,
                after: Duration.format(Duration.fromInputUnsafe(timeout)),
                tail: text,
              }),
            ),
          ),
      }),
    );

  const line = (pattern: RegExp, timeout: Duration.Input) => {
    let scanned = 0;
    const find = Effect.sync((): RegExpExecArray | undefined => {
      for (; scanned < lines.length; scanned += 1) {
        const match = pattern.exec(lines[scanned] ?? "");
        if (match !== null) {
          return match;
        }
      }
      return undefined;
    });
    return ready(
      `a line matching ${pattern}`,
      SubscriptionRef.changes(printed).pipe(
        Stream.mapEffect(() => find),
        Stream.filter((match): match is RegExpExecArray => match !== undefined),
        Stream.runHead,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.never,
            onSome: Effect.succeed,
          }),
        ),
      ),
      timeout,
    );
  };

  const settled = (quiet: Duration.Input, limit: Duration.Input) =>
    SubscriptionRef.changes(printed).pipe(
      Stream.debounce(quiet),
      Stream.runHead,
      Effect.timeoutOption(limit),
      Effect.asVoid,
    );

  return {
    name: options.name,
    settled,
    pid: handle.pid,
    logFile,
    tail,
    output: Effect.sync(() => [...lines]),
    outputOf: (stream) =>
      Effect.sync(() =>
        (stream === "stdout" ? stdout : stderr)
          .map((text) => `${text}\n`)
          .join(""),
      ),
    line,
    ready,
    exited: Deferred.await(exited),
    finished: Effect.tap(Deferred.await(exited), () =>
      Fiber.join(readers).pipe(Effect.timeoutOption("5 seconds")),
    ),
    ledger: entry,
  } satisfies Supervised;
});
