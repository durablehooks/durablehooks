#!/usr/bin/env bun
/**
 * `bun run test:e2e`: the journeys, against the instances `bun run e2e:up`
 * keeps up, or against instances started for this run when there are none.
 *
 *   bun run test:e2e                         # every journey
 *   bun run test:e2e e2e/journeys/local      # both runners, sign-in off
 *   bun run test:browser                     # browser journeys only
 *
 * Started for a run of the local journeys alone, they are Acme and the
 * stack with sign-in off: those journeys never reach the other
 * (`Instances.stacksFor`). Its first line says which, and how long that
 * took. Bun runs *.test.ts and e2e.com runs *.e2e.ts, sharing the same
 * instances and bundled CLI. Run the two pools in turn so neither starves
 * the Workers on a small machine.
 * Instances this run started are stopped, and their files removed, when it
 * ends, however it ends.
 */
import { BunRuntime } from "@effect/platform-bun";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Console, Effect, Fiber, Option } from "effect";
import { stackStatus } from "./support/Diagnostics.ts";
import * as Instances from "./support/Instances.ts";
import * as Reaper from "./support/Reaper.ts";
import * as Repository from "./support/Repository.ts";
import { RunDirectory } from "./support/RunDirectory.ts";
import * as World from "./support/World.ts";

const browserOnly = process.argv[2] === "--browser";
const args = process.argv
  .slice(browserOnly ? 3 : 2)
  .map((arg) => (arg.startsWith("./") ? arg.slice(2) : arg));
const paths = args.filter((arg) => arg.startsWith("e2e/"));

// Flags belong to one runner. Without a path, Bun used to be able to
// report success without running any of the browser journeys.
if (!browserOnly && args.length > 0 && paths.length === 0) {
  console.error(
    "test:e2e needs an explicit journey path with Bun flags. Use test:browser for browser flags or test:e2e without arguments for both suites.",
  );
  process.exit(2);
}

/** The stacks the journeys asked for need. */
const stacks = Instances.stacksFor(paths);

/**
 * Instances someone else started that lack a stack this run needs: said,
 * and the run ends. They are theirs to stop.
 */
const lacking = (instances: Instances.Instances) =>
  Effect.as(
    Console.error(
      `e2e: the instances of pid ${instances.runner.pid} have no stack with sign-in on, which these journeys need. Wait for that run to end, then run again.`,
    ),
    1,
  );

/**
 * `dh` bundled from source for this run (`support/Dh.ts`): the same code,
 * and half the start-up of running the source, a few hundred times a run.
 */
const bundleCli = Effect.gen(function* () {
  const run = yield* RunDirectory;
  const outfile = join(run.path, "dh.js");
  const built = yield* Effect.promise(() =>
    Bun.build({
      entrypoints: [Repository.cli],
      target: "bun",
      outdir: run.path,
      naming: "dh.js",
    }),
  );
  return built.success ? Option.some(outfile) : Option.none<string>();
});

/**
 * One journey runner. Its output is passed straight through,
 * or, with `buffered`, kept and printed when it ends, so that two running
 * at once do not interleave.
 */
const runTests = (
  cli: Option.Option<string>,
  flags: ReadonlyArray<string>,
  buffered: boolean,
  browserUrl?: string,
) =>
  Effect.callback<number>((resume) => {
    const child = Bun.spawn(
      browserUrl === undefined
        ? [process.execPath, "test", "--config=e2e/bunfig.toml", ...flags]
        : [
            process.execPath,
            "--bun",
            "./node_modules/.bin/e2e",
            "run",
            ...flags,
          ],
      {
        cwd:
          browserUrl === undefined
            ? Repository.root
            : join(Repository.root, "e2e"),
        stdin: "inherit",
        stdout: buffered ? "pipe" : "inherit",
        stderr: buffered ? "pipe" : "inherit",
        env: {
          ...process.env,
          DURABLEHOOKS_E2E_WORKER: "1",
          ...(browserUrl === undefined
            ? {}
            : {
                DURABLEHOOKS_E2E_WEB_URL: browserUrl,
                E2E_TELEMETRY_DISABLED: "1",
              }),
          ...Option.match(cli, {
            onNone: () => ({}),
            onSome: (path) => ({ DURABLEHOOKS_E2E_DH: path }),
          }),
        },
      },
    );
    void (async () => {
      const code = await child.exited;
      if (buffered) {
        process.stderr.write(await new Response(child.stderr).text());
        process.stdout.write(await new Response(child.stdout).text());
      }
      resume(Effect.succeed(code));
    })();
    return Effect.promise(() => {
      child.kill("SIGINT");
      return child.exited;
    });
  });

/**
 * Bound Bun workers so the stacks and CLI still have CPU. The browser
 * runner has its own limit in e2e.config.ts and runs after Bun finishes.
 */
const workers = (atMost: number) =>
  `--parallel=${Math.max(1, Math.min(atMost, Math.floor(availableParallelism() / 2)))}`;

const atOnce = `--max-concurrency=${Math.max(2, availableParallelism())}`;

const bunJourneys = (cli: Option.Option<string>, args: readonly string[]) => {
  const named = args.some((arg) => arg.startsWith("e2e/"));
  if (named) {
    return runTests(cli, [workers(6), "--concurrent", atOnce, ...args], false);
  }
  return Effect.map(
    Effect.all(
      [
        runTests(
          cli,
          [workers(4), "--concurrent", atOnce, ...args, "e2e/journeys/local"],
          false,
        ),
        runTests(
          cli,
          [workers(4), "--concurrent", atOnce, ...args, "e2e/journeys/hosted"],
          true,
        ),
      ],
      { concurrency: 2 },
    ),
    (codes) => Math.max(...codes),
  );
};

/** A directory selects both kinds of journey. Never widen a single file to the entire other suite. */
const journeys = Effect.fn("Run.journeys")(function* (
  cli: Option.Option<string>,
  instances: Instances.Instances,
) {
  const bunArgs = args.filter((arg) => !arg.endsWith(".e2e.ts"));
  const browserPaths = paths.filter((path) => !path.endsWith(".test.ts"));
  let result = 0;
  if (
    !browserOnly &&
    (paths.length === 0 || bunArgs.some((arg) => arg.startsWith("e2e/")))
  ) {
    result = yield* bunJourneys(cli, bunArgs);
  }
  if (browserOnly || browserPaths.length > 0 || args.length === 0) {
    const browserArgs = browserOnly ? args : browserPaths;
    const code = yield* runTests(
      cli,
      browserArgs.map((path) => path.replace(/^e2e\//, "")),
      false,
      Instances.attachedStack(instances.open, false).webUrl,
    );
    if (code !== 0 && process.env["CI"]) {
      yield* Console.error(
        "e2e: stack status after browser failure",
        JSON.stringify(yield* stackStatus(instances)),
      );
    }
    result = Math.max(result, code);
  }
  return result;
});

const program = Effect.gen(function* () {
  const startedAt = Date.now();
  const reaped = yield* Reaper.reap();
  const running = yield* Instances.find;
  // Bundle while the stacks start. Attached runs use the same bundle.
  const cli = yield* Effect.forkChild(bundleCli);
  let code: number;
  if (Option.isSome(running) && !Instances.serves(running.value, stacks)) {
    code = yield* lacking(running.value);
  } else if (Option.isSome(running)) {
    yield* Console.log(
      `e2e: attached to the instances of \`bun run e2e:up\` (pid ${running.value.runner.pid}) in ${Date.now() - startedAt}ms.`,
    );
    if (reaped.length > 0) yield* Console.error(Reaper.describe(reaped));
    code = yield* journeys(yield* Fiber.join(cli), running.value);
  } else {
    yield* Console.log(
      "e2e: no instances are up (`bun run e2e:up` keeps some): starting this run's own...",
    );
    if (reaped.length > 0) yield* Console.error(Reaper.describe(reaped));
    code = yield* Effect.scoped(
      Effect.gen(function* () {
        const { instances } = yield* Instances.start({
          followEdits: false,
          stacks,
        });
        yield* Console.log(
          `e2e: started in ${(instances.startedInMillis / 1000).toFixed(1)}s.`,
        );
        return yield* journeys(yield* Fiber.join(cli), instances);
      }),
    ).pipe(
      // Someone claimed the instances between the look and the start:
      // theirs are the ones to use, once they are up.
      Effect.catchTag("AlreadyClaimed", (claimed) =>
        Effect.gen(function* () {
          const theirs = yield* Instances.find;
          if (Option.isNone(theirs)) {
            yield* Console.error(
              `e2e: pid ${claimed.pid} holds the instances but they are not answering. Stop them with \`bun run e2e:down\`, then run again.`,
            );
            return 1;
          }
          if (!Instances.serves(theirs.value, stacks)) {
            return yield* lacking(theirs.value);
          }
          yield* Console.log(
            `e2e: attached to the instances pid ${claimed.pid} was starting.`,
          );
          return yield* journeys(yield* Fiber.join(cli), theirs.value);
        }),
      ),
    );
  }
  process.exitCode = code;
}).pipe(Effect.provide(World.Base));

BunRuntime.runMain(program);
