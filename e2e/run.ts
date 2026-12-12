#!/usr/bin/env bun
/**
 * `bun run test:e2e`: the journeys, against the instances `bun run e2e:up`
 * keeps up, or against instances started for this run when there are none.
 *
 *   bun run test:e2e                         # every journey
 *   bun run test:e2e e2e/journeys/local      # some; any `bun test` argument
 *
 * Started for a run of the local journeys alone, they are Acme and the
 * stack with sign-in off: those journeys never reach the other
 * (`Instances.stacksFor`). Its first line says which, and how long that
 * took. Then it runs
 * `bun test` over `e2e/journeys`, files in parallel workers and the tests
 * of a file concurrently: journeys are isolated by environment, and spend
 * their time waiting on HTTP. Every worker attaches to the same instances.
 * Instances this run started are stopped, and their files removed, when it
 * ends, however it ends.
 */
import { BunRuntime } from "@effect/platform-bun";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Console, Effect, Fiber, Option } from "effect";
import * as Instances from "./support/Instances.ts";
import * as Reaper from "./support/Reaper.ts";
import * as Repository from "./support/Repository.ts";
import { RunDirectory } from "./support/RunDirectory.ts";
import * as World from "./support/World.ts";

const args = process.argv.slice(2);

/** The stacks the journeys asked for need. */
const stacks = Instances.stacksFor(
  args.filter((arg) => arg.startsWith("e2e/")),
);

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
 * One `bun test` over some journeys. Its output is passed straight through,
 * or, with `buffered`, kept and printed when it ends, so that two running
 * at once do not interleave.
 */
const bunTest = (
  cli: Option.Option<string>,
  flags: ReadonlyArray<string>,
  buffered: boolean,
) =>
  Effect.callback<number>((resume) => {
    const child = Bun.spawn(
      [process.execPath, "test", "--config=e2e/bunfig.toml", ...flags],
      {
        cwd: Repository.root,
        stdin: "inherit",
        stdout: buffered ? "pipe" : "inherit",
        stderr: buffered ? "pipe" : "inherit",
        env: {
          ...process.env,
          DURABLEHOOKS_E2E_WORKER: "1",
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
 * The journeys. Given no paths, the local and the hosted ones run at the
 * same time, each half in four workers with the tests of a file run
 * concurrently; the hosted half's output is printed when it ends, so the
 * two do not interleave. Given paths, one `bun test` runs them.
 *
 * Four workers a half is a measurement, not a limit: the run is bound by
 * CPU, spent starting `dh` processes, and on a 12-core machine more workers
 * were slower (about 19 seconds at six or eight against 17 at four).
 *
 * The stacks, Chrome and the `dh` processes need the same cores, so a
 * smaller machine gets fewer workers: a worker for every two cores, up to
 * those counts. On CI's two cores, six workers starved the stacks, and a
 * sign-up, which hashes a password, took longer than the journey waited.
 *
 * A worker runs the journeys of a file at once, and those need the cores
 * too: no more of them than the machine has cores, and never fewer than
 * two. No file has more than nine, so a machine with nine cores or more
 * runs as it did.
 * On two cores the six control plane journeys, a Chrome each, took 30 to
 * 45 seconds apiece run together (4 to 9 on four cores), the control
 * database was locked for seconds at a time, and one in three runs failed
 * on a page's 15 or 30 second wait.
 */
const workers = (atMost: number) =>
  `--parallel=${Math.max(1, Math.min(atMost, Math.floor(availableParallelism() / 2)))}`;

const atOnce = `--max-concurrency=${Math.max(2, availableParallelism())}`;

const journeys = (cli: Option.Option<string>) => {
  const named = args.some((arg) => arg.startsWith("e2e/"));
  if (named) {
    return bunTest(cli, [workers(6), "--concurrent", atOnce, ...args], false);
  }
  return Effect.map(
    Effect.all(
      [
        bunTest(
          cli,
          [workers(4), "--concurrent", atOnce, ...args, "e2e/journeys/local"],
          false,
        ),
        bunTest(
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
    code = yield* journeys(yield* Fiber.join(cli));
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
        return yield* journeys(yield* Fiber.join(cli));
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
          return yield* journeys(yield* Fiber.join(cli));
        }),
      ),
    );
  }
  process.exitCode = code;
}).pipe(Effect.provide(World.Base));

BunRuntime.runMain(program);
