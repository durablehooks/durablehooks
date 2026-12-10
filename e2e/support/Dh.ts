/**
 * `dh` as a person runs it: `bun apps/cli/src/main.ts ...`, spawned by path
 * and never imported, in a directory of its own.
 *
 * Each `Dh` has its own config directory (`DURABLEHOOKS_CONFIG_DIR`), so a
 * sign-in in one journey is invisible to the next, and an environment from
 * which every inherited `DURABLEHOOKS_*` variable has been removed. What it
 * is given instead is the address of the local stack, the way the stack
 * itself is told (`DURABLEHOOKS_DEV_API_PORT`, `..._INGEST_PORT`): the run's
 * open stack, so `--local` never reaches a stack someone else is running.
 *
 * Told nothing, `dh` goes to the hosted service (docs/cli.md). A `Dh` given
 * `hosted` is a stranger's: nothing remembered, and the hosted service is
 * the run's hosted stack (`DURABLEHOOKS_HOSTED_API_URL`, which `dh` reads
 * for this). Any other is a developer's in this repository, who has run
 * `dh use local` once: its plain commands go to the open stack, and the
 * hosted service is an address where nothing answers, so no journey ever
 * reaches the real one.
 *
 * `bun run test:e2e` bundles the CLI from source once per run and names the
 * bundle in `DURABLEHOOKS_E2E_DH`: the same code, started in half the time,
 * which matters when a run starts a few hundred of them. Without it, the
 * source is run, as `bun dh` does.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Context, Effect, Option, Schema, Scope } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import type { Ledger } from "./Ledger.ts";
import type { Stack } from "./LocalStack.ts";
import * as Repository from "./Repository.ts";
import { RunDirectory } from "./RunDirectory.ts";
import * as Supervised from "./Supervised.ts";

export interface Finished {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** `--json` output that did not have the shape a journey expects. */
export class UnexpectedOutput extends Schema.TaggedError<UnexpectedOutput>()(
  "UnexpectedOutput",
  { command: Schema.String, message: Schema.String, output: Schema.String },
) {}

export interface Dh {
  /** Where this `dh` keeps its credentials. */
  readonly configDir: string;
  /** The directory it runs in, where a journey writes its config file. */
  readonly workDir: string;
  /** Runs a command to the end. */
  readonly run: (...args: ReadonlyArray<string>) => Effect.Effect<Finished>;
  /** Runs a command that prints `--json`, and decodes what it printed. */
  readonly json: <S extends Schema.Top>(
    schema: S,
    ...args: ReadonlyArray<string>
  ) => Effect.Effect<S["Type"], UnexpectedOutput, S["DecodingServices"]>;
  /** Starts a command that keeps running, such as `dh login`. */
  readonly start: (
    ...args: ReadonlyArray<string>
  ) => Effect.Effect<Supervised.Supervised, never, Scope.Scope>;
  /** Writes a file in the working directory, and returns its path. */
  readonly write: (name: string, content: string) => Effect.Effect<string>;
}

/** Where nothing answers: the hosted service of a developer's `dh`. */
const nowhere = "http://127.0.0.1:9";

type Services =
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | Ledger | RunDirectory;

export const make = Effect.fn("Dh.make")(function* (options: {
  /** The stack `--local` means. */
  readonly local: Stack;
  /**
   * The stack a `dh` told nothing goes to, for a stranger's `dh` that has
   * remembered nothing. Without it, the `dh` has run `dh use local`.
   */
  readonly hosted?: Stack;
  /** Sets `DURABLEHOOKS_ENVIRONMENT`, as a person might export it. */
  readonly environment?: string;
  /** Other variables a person might export, such as `DURABLEHOOKS_API_KEY`. */
  readonly env?: Readonly<Record<string, string>>;
  /** Another `dh`'s config directory, to share what it remembers. */
  readonly configDir?: string;
}): Effect.fn.Return<Dh, never, Services> {
  const run = yield* RunDirectory;
  const configDir = options.configDir ?? (yield* run.directory("dh-config"));
  const workDir = yield* run.directory("dh-project");
  // Without the scope `make` ran in: each command runs in the caller's, so
  // a `dh` made once can be used by later journeys.
  const context = Context.omit(Scope.Scope)(
    yield* Effect.context<Exclude<Services, Scope.Scope>>(),
  );

  const credentials = join(configDir, "credentials.json");
  if (options.hosted === undefined && !existsSync(credentials)) {
    // What `dh use local` leaves, written as `Owner.ts` writes a session.
    writeFileSync(
      credentials,
      JSON.stringify({ current: "local", sessions: {} }),
      {
        mode: 0o600,
      },
    );
  }

  const env = Supervised.scrubbedEnvironment({
    DURABLEHOOKS_CONFIG_DIR: configDir,
    DURABLEHOOKS_HOSTED_API_URL: options.hosted?.apiUrl ?? nowhere,
    ...Option.match(options.local.local, {
      onNone: () => ({}),
      // `dh` finds the local API by its port; where ingest is, it asks.
      onSome: (local) => ({
        DURABLEHOOKS_DEV_API_PORT: String(local.apiPort),
      }),
    }),
    ...(options.environment === undefined
      ? {}
      : { DURABLEHOOKS_ENVIRONMENT: options.environment }),
    ...options.env,
  });

  const bundle = process.env["DURABLEHOOKS_E2E_DH"];
  const cli = bundle ?? Repository.cli;
  const start = (...args: ReadonlyArray<string>) =>
    Supervised.start({
      name: `dh ${args.slice(0, 2).join(" ")}`,
      command: process.execPath,
      args: [cli, ...args],
      cwd: workDir,
      env,
      marker: cli,
      // A person's own `dh` runs the source: only what was recorded counts.
      // The run's bundle is its own.
      uniqueMarker: bundle !== undefined,
      polite: "SIGINT",
      grace: "5 seconds",
    }).pipe(Effect.provide(context));

  const runOnce = (...args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const process = yield* start(...args);
        const code = yield* process.finished;
        return {
          code,
          stdout: yield* process.outputOf("stdout"),
          stderr: yield* process.outputOf("stderr"),
        } satisfies Finished;
      }),
    );

  const json = <S extends Schema.Top>(
    schema: S,
    ...args: ReadonlyArray<string>
  ) =>
    Effect.gen(function* () {
      const finished = yield* runOnce(...args, "--json");
      const command = `dh ${args.join(" ")} --json`;
      if (finished.code !== 0) {
        return yield* new UnexpectedOutput({
          command,
          message: `exited with ${finished.code}`,
          output: `${finished.stdout}${finished.stderr}`,
        });
      }
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
        finished.stdout,
      ).pipe(
        Effect.mapError(
          (error) =>
            new UnexpectedOutput({
              command,
              message: error.message,
              output: finished.stdout,
            }),
        ),
      );
    });

  return {
    configDir,
    workDir,
    run: runOnce,
    json,
    start,
    write: (name, content) =>
      Effect.sync(() => {
        const path = join(workDir, name);
        writeFileSync(path, content);
        return path;
      }),
  } satisfies Dh;
});
