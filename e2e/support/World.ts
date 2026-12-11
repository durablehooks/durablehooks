/**
 * The world an end-to-end run happens in, as two `ManagedRuntime`s.
 *
 * - `harness`: what every test needs (the process spawner, the run's
 *   temporary directory, the ledger). Tests of the harness itself use only
 *   this, and start and stop their own stacks.
 * - `world`: that, plus Acme and two Durablehooks stacks, one with sign-in
 *   off and one with sign-in on, started at the same time. It is built the
 *   first time a journey needs it and shared by every journey in the run.
 *   Attached to instances a run of the local journeys alone started, it
 *   has no stack with sign-in on (`Instances.stacksFor`), and a stand-in
 *   where nothing answers takes its place.
 *
 * Both are disposed by the preload's `afterAll`, and by its signal handlers
 * when the run is interrupted. Disposing a runtime interrupts every fiber it
 * runs, so a journey part-way through has its own scope closed too.
 *
 * `DURABLEHOOKS_E2E_HOSTED_API_URL` and `..._INGEST_URL` point the hosted
 * journeys at a stack this run does not start; see `LocalStack.attached`.
 */
import { BunServices } from "@effect/platform-bun";
import {
  Config,
  Console,
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Ref,
} from "effect";
import { Acme } from "./Acme.ts";
import * as Instances from "./Instances.ts";
import { Ledger } from "./Ledger.ts";
import * as LocalStack from "./LocalStack.ts";
import { RunDirectory } from "./RunDirectory.ts";

/**
 * Addresses that may sign up on the hosted stack. Each journey that signs
 * up takes a new one, so no two share an account.
 */
export class Accounts extends Context.Service<
  Accounts,
  { readonly next: Effect.Effect<string> }
>()("e2e/Accounts") {
  /**
   * The pool of a long-lived hosted stage, shared with other runs and
   * workers through `Instances.takeAccounts`.
   */
  static readonly pooled = (stage: string, size: number) =>
    Layer.succeed(
      Accounts,
      Accounts.of({
        next: Effect.flatMap(Instances.takeAccounts(stage, 1), ({ from }) =>
          from >= size
            ? Effect.die(
                new Error(
                  `All ${size} addresses of ${stage}'s sign-up pool have been used. Restart \`bun run e2e:up\` for a fresh pool.`,
                ),
              )
            : Effect.succeed(Instances.address(stage, from)),
        ),
      }),
    );

  static readonly local = (addresses: ReadonlyArray<string>) =>
    Layer.effect(
      Accounts,
      Effect.gen(function* () {
        const used = yield* Ref.make(0);
        return Accounts.of({
          next: Ref.getAndUpdate(used, (n) => n + 1).pipe(
            Effect.flatMap((n) => {
              const address = addresses[n];
              return address === undefined
                ? Effect.die(
                    new Error(
                      "Every allowlisted address has been used: add more in World.ts.",
                    ),
                  )
                : Effect.succeed(address);
            }),
          ),
        });
      }),
    );
}

/**
 * Enough for a run's hosted journeys, on a stack started for the run,
 * each carrying the stage's name.
 */
const addresses = (stage: string) =>
  Array.from({ length: 100 }, (_, n) => Instances.address(stage, n));

export const Base = Ledger.layer.pipe(
  Layer.provideMerge(RunDirectory.layer),
  Layer.provideMerge(BunServices.layer),
);

/** Either way, the hosted journeys get a `HostedStack` and `Accounts`. */
type Hosted = Layer.Layer<
  Accounts | LocalStack.HostedStack,
  Config.ConfigError | LocalStack.StackNotReady,
  Layer.Success<typeof Base> | Acme
>;

const attachedHosted: Hosted = Layer.mergeAll(
  LocalStack.hostedAttached,
  Layer.unwrap(
    Effect.map(Config.String("DURABLEHOOKS_E2E_HOSTED_ALLOWLIST"), (list) =>
      Accounts.local(list.split(",").map((address) => address.trim())),
    ),
  ),
);

const localHosted: Hosted = Layer.unwrap(
  Effect.gen(function* () {
    const stack = yield* LocalStack.HostedStack;
    return Accounts.local(addresses(stack.name));
  }),
).pipe(Layer.provideMerge(LocalStack.hostedLocal(addresses)));

const hosted = Layer.unwrap(
  Effect.map(
    Config.option(Config.String("DURABLEHOOKS_E2E_HOSTED_API_URL")),
    (url) => (Option.isSome(url) ? attachedHosted : localHosted),
  ),
);

/** Acme, then both stacks at once: each stack's canary needs Acme. */
const booted = Layer.mergeAll(LocalStack.openLocal, hosted).pipe(
  Layer.provideMerge(Acme.local),
);

/**
 * The stack with sign-in on, where the run started none: its addresses are
 * where nothing answers, and an account from it is a defect that says why.
 * Only the local journeys run then, and none of them reaches it.
 */
const notStarted =
  "this run started no stack with sign-in on: it runs only e2e/journeys/local";

const noHosted = Layer.mergeAll(
  Layer.succeed(LocalStack.HostedStack, {
    name: "not-started",
    signIn: true,
    apiUrl: "http://127.0.0.1:9",
    ingestUrl: "http://127.0.0.1:9",
    webUrl: "http://127.0.0.1:9",
    adminUrl: "",
    local: Option.none(),
    tail: () => Effect.succeed(`(${notStarted})`),
  }),
  Layer.succeed(
    Accounts,
    Accounts.of({ next: Effect.die(new Error(notStarted)) }),
  ),
);

/** The instances `bun run e2e:up` (or the run's wrapper) keeps running. */
const attached = (instances: Instances.Instances) =>
  Layer.mergeAll(
    Acme.client(instances.acme.url),
    Layer.succeed(
      LocalStack.OpenStack,
      Instances.attachedStack(instances.open, false),
    ),
    instances.hosted === null
      ? noHosted
      : Layer.mergeAll(
          Layer.succeed(
            LocalStack.HostedStack,
            Instances.attachedStack(instances.hosted, true),
          ),
          Accounts.pooled(instances.hosted.stage, instances.poolSize),
        ),
  );

/**
 * Attaches to running instances when there are some, and otherwise starts
 * its own for this process, stopped when it ends. Says which, and how long
 * it took, on stderr.
 */
const chosen = Layer.unwrap(
  Effect.gen(function* () {
    const startedAt = Date.now();
    const found = yield* Instances.find;
    if (Option.isSome(found)) {
      // Under `bun run test:e2e` the run has said so already, once.
      if (process.env["DURABLEHOOKS_E2E_WORKER"] === "1") {
        return attached(found.value);
      }
      yield* Console.error(
        `e2e: attached to running instances (pid ${found.value.runner.pid}; ${found.value.open.stage}, ${found.value.hosted?.stage ?? "no stack with sign-in on"}) in ${Date.now() - startedAt}ms.`,
      );
      return attached(found.value);
    }
    yield* Console.error(
      "e2e: no instances are up (`bun run e2e:up`): starting this run's own.",
    );
    return booted.pipe(
      Layer.tap(() =>
        Console.error(
          `e2e: this run's instances started in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`,
        ),
      ),
    );
  }),
);

export const World = chosen.pipe(Layer.provideMerge(Base));

export const harness = ManagedRuntime.make(Base);
export const world = ManagedRuntime.make(World);

/** Ends the run: interrupts what is running and closes every scope. */
export const dispose = () => Promise.all([world.dispose(), harness.dispose()]);
