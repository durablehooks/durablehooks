/**
 * How an end-to-end test is written: `journey` for one that uses the world
 * (Acme and both stacks), `harnessTest` for one that tests the harness and
 * starts what it needs itself.
 *
 *   journey("a developer ...", Effect.gen(function* () { ... }), { timeout: 120_000 })
 *
 * Each test runs in a scope of its own, closed however the test ends. The
 * Effect is given a little less time than the test, so on a timeout its
 * scope closes, and its processes are stopped, before Bun gives up on it.
 * When a journey fails, the end of each stack's output and what Acme
 * recorded are written to a file whose path is printed, and the run's logs
 * are kept. They are not printed: a dozen failures would bury the errors.
 *
 * `failing` marks an expected failure: a journey whose expectations are
 * right and which the product does not meet yet. The expectation the
 * product does not meet is wrapped in `gap`, and only that one may fail: the
 * journey passes while a `gap` fails, and prints the reason. It fails if it
 * passes (the product has caught up: remove the mark and the `gap`), and if
 * it fails any other way (another `expect`, such as a step that sets the
 * journey up, a timeout, a crash, a harness error), so a broken test cannot
 * hide behind the mark. A `gap` that fails in a journey not marked
 * `failing` fails it like any other `expect`.
 *
 * `ownStack` gives a journey a stack with sign-in off of its own, as its
 * `OpenStack`: started in its scope (`LocalStack.start`, with the run's
 * ledger, so it is stopped and its files removed however the journey ends,
 * and reaped after a run that was killed), whether the run started its
 * instances or attached to `bun run e2e:up`'s. Only for a journey whose
 * expectation depends on nothing else using the stack at the same time: a
 * start costs about 15 seconds of a core or two.
 */
import { beforeAll, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Cause, Console, Effect, Exit, type Layer, type Scope } from "effect";
import { Acme } from "./Acme.ts";
import * as LocalStack from "./LocalStack.ts";
import { HostedStack, OpenStack } from "./LocalStack.ts";
import { RunDirectory } from "./RunDirectory.ts";
import * as World from "./World.ts";

export interface Options {
  /** Milliseconds for the whole test. */
  readonly timeout?: number;
  /** Why the journey cannot run here, if it cannot: it is then skipped. */
  readonly skip?: string | undefined;
  /**
   * What the product does instead, in one line, when it does not do what
   * the journey expects at its `gap`. See the module comment.
   */
  readonly failing?: string;
  /**
   * Runs at the same time as the file's other concurrent journeys. Only for
   * one that spends its time waiting on Durablehooks, such as for a
   * delivery's timeout, and shares nothing with the others.
   */
  readonly concurrent?: boolean;
  /**
   * Runs on a stack of its own, which nothing else sends to: see the module
   * comment. Its start is given `ownStackTimeout` beside `timeout`.
   */
  readonly ownStack?: boolean;
}

/** The colour codes Bun puts in a message when its output is a terminal. */
// oxlint-disable-next-line no-control-regex
const colour = /\u001b\[[0-9;]*m/g;

/**
 * Bun's `expect` throws a plain `Error` whose message starts like this,
 * once the colours it has in a terminal are taken out.
 */
const isAssertion = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.replace(colour, "").startsWith("expect(");

/** A `gap`'s expectation, which failed. */
export class KnownGap extends Error {
  constructor(failed: Error) {
    super(
      `A known gap failed. If the journey is not marked \`failing\`, the product has gone back on it:\n${failed.message}`,
    );
  }
}

/**
 * The expectation a journey marked `failing` is waiting for the product to
 * meet: the one place its failure is the expected one.
 *
 *   yield* gap(() => expect(refused.text).toContain("ap"));
 */
export const gap = (expectation: () => void): Effect.Effect<void> =>
  Effect.sync(() => {
    try {
      expectation();
    } catch (error) {
      throw isAssertion(error) ? new KnownGap(error as Error) : error;
    }
  });

/** Turns a journey into its expected failure. */
const expectFailure =
  (name: string, reason: string) =>
  <E, R>(self: Effect.Effect<void, E, R>): Effect.Effect<void, E, R> =>
    Effect.matchCauseEffect(self, {
      onSuccess: () =>
        Effect.die(
          new Error(
            `"${name}" is marked failing (${reason}), and it passed. The product now does this: remove \`failing\`.`,
          ),
        ),
      onFailure: (cause) =>
        Cause.squash(cause) instanceof KnownGap
          ? Console.warn(`Expected failure: ${name}\n  ${reason}`)
          : Effect.failCause(cause),
    });

const defaultTimeout = 120_000;
/**
 * How long a journey's own stack may take to start, added to its timeout:
 * about 15 seconds on a laptop, longer on a busy runner.
 */
const ownStackTimeout = 120_000;
/** How long the world may take to start: two stacks and their canaries. */
const worldTimeout = 300_000;

export type WorldServices = Layer.Success<typeof World.World>;
export type HarnessServices = Layer.Success<typeof World.Base>;

const indent = (text: string) =>
  text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/** What explains a failed journey: the stacks' output and Acme's records. */
const diagnostics = Effect.gen(function* () {
  const open = yield* OpenStack;
  const hosted = yield* HostedStack;
  const acme = yield* Acme;
  const recorded = yield* acme.everything.pipe(
    Effect.map((all) =>
      JSON.stringify(
        all.receivers.map((receiver) => ({
          ...receiver,
          requests: receiver.requests.map(({ bodyBase64, ...request }) => ({
            ...request,
            body: Buffer.from(bodyBase64, "base64")
              .toString("utf8")
              .slice(0, 400),
          })),
        })),
        null,
        2,
      ),
    ),
    Effect.orElseSucceed(() => "(Acme did not answer)"),
  );
  const run = yield* RunDirectory;
  yield* run.keep;
  const file = join(yield* run.directory("failure"), "details.txt");
  const details = [
    `--- sign-in off stack ${open.name}, last lines:`,
    indent(yield* open.tail(200)),
    `--- sign-in on stack ${hosted.name}, last lines:`,
    indent(yield* hosted.tail(200)),
    "--- what Acme's receivers were sent:",
    indent(recorded),
    `--- logs: ${run.path}`,
  ].join("\n");
  yield* Effect.sync(() => writeFileSync(file, details));
  return `what the stacks logged and what Acme was sent: ${file}`;
});

const run = <R, E>(
  name: string,
  runtime: {
    readonly runPromiseExit: (
      effect: Effect.Effect<void, E, R>,
    ) => Promise<Exit.Exit<void, unknown>>;
  },
  effect: Effect.Effect<void, E, R>,
  timeout: number,
  explain: Effect.Effect<string, never, R>,
  expected: (self: Effect.Effect<void, E, R>) => Effect.Effect<void, E, R> = (
    self,
  ) => self,
) =>
  runtime
    .runPromiseExit(
      effect.pipe(
        Effect.scoped,
        expected,
        Effect.timeout(Math.max(timeout - 3_000, 1_000)),
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : // Bun prints the error itself; this says where the rest is.
              Effect.flatMap(explain, (text) =>
                Console.error(`Failed: ${name}\n  ${text}`),
              ),
        ),
      ) as Effect.Effect<void, E, R>,
    )
    .then((exit) => {
      if (Exit.isFailure(exit)) {
        throw Cause.hasInterruptsOnly(exit.cause)
          ? new Error("Interrupted: the run is stopping.")
          : Cause.squash(exit.cause);
      }
    });

/** A test that uses the world: Acme, `OpenStack` and `HostedStack`. */
export const journey = <E>(
  name: string,
  effect: Effect.Effect<void, E, WorldServices | Scope.Scope>,
  options: Options = {},
): void => {
  const skip = options.skip;
  if (skip !== undefined) {
    console.warn(`Skipping "${name}": ${skip}`);
    test.skipIf(true)(name, () => undefined);
    return;
  }
  // Once per call, so every file that has journeys waits for the world
  // outside its tests' time. The world itself is built once.
  beforeAll(() => World.world.context().then(() => undefined), worldTimeout);
  const ownStack = options.ownStack === true;
  const timeout =
    (options.timeout ?? defaultTimeout) + (ownStack ? ownStackTimeout : 0);
  (options.concurrent === true ? test.concurrent : test)(
    name,
    () => {
      let own: LocalStack.Stack | undefined;
      const journey = ownStack
        ? Effect.flatMap(LocalStack.start({ signIn: false }), (stack) => {
            own = stack;
            return Effect.provideService(effect, OpenStack, stack);
          })
        : effect;
      return run(
        name,
        World.world,
        journey as Effect.Effect<void, E, WorldServices>,
        timeout,
        Effect.suspend(() =>
          own === undefined
            ? diagnostics
            : Effect.provideService(diagnostics, OpenStack, own),
        ),
        options.failing === undefined
          ? undefined
          : expectFailure(name, options.failing),
      );
    },
    timeout,
  );
};

/** A test of the harness: it starts its own stacks and Acme. */
export const harnessTest = <E>(
  name: string,
  effect: Effect.Effect<void, E, HarnessServices | Scope.Scope>,
  options: Options = {},
): void => {
  const timeout = options.timeout ?? defaultTimeout;
  test(
    name,
    () =>
      run(
        name,
        World.harness,
        effect as Effect.Effect<void, E, HarnessServices>,
        timeout,
        Effect.gen(function* () {
          const dir = yield* RunDirectory;
          yield* dir.keep;
          return `logs: ${dir.path}`;
        }),
      ),
    timeout,
  );
};
