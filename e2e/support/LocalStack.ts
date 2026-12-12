/**
 * One Durablehooks stack for one run, as a scoped resource.
 *
 * `LocalStack.start` runs `bun alchemy dev --stage e2e_<random>` from the
 * checkout on four free ports, the way a person runs a second stack beside
 * their own (CONTRIBUTING.md). It is ready only when all of these hold:
 *
 * 1. `alchemy dev` printed `Done`, with the ports it was given. A port taken
 *    in the meantime makes Alchemy serve elsewhere; that attempt is stopped
 *    and the stack started again on new ports.
 * 2. The API and the ingest Worker answer HTTP.
 * 3. The dispatcher is consuming the queue. The local queue drops a message
 *    sent before its consumer registers, and the sweep sends it 30 seconds
 *    later (docs/definition.md, "A lost message costs 30 seconds"). So a
 *    canary webhook is routed to Acme and sent until one arrives within
 *    seconds of being sent, which only the queue can do.
 *
 * The stack with sign-in on sends account mail, as the hosted service does:
 * it is given a sender, signing up sends a code that must be entered
 * before the account has a session, and a password is reset by a code.
 * The local simulator writes each mail to a file (`Mailbox.ts`). Every
 * address the stack lets sign up, its operator's and its canary's carry
 * the stage's name (`addressFor`), so the mail to them is the stage's own.
 *
 * Closing the scope stops the whole process tree, checks that its ports
 * are closed, and removes every file the stage left in `.alchemy/`
 * (`StageFiles`), the mail it sent included. The run's ledger keeps the stage listed until all of that
 * is done, so a run killed part-way is cleaned up by the next.
 *
 * `attached` is the same service for a stack this run did not start: it
 * takes the addresses from the environment and starts and removes nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schedule,
  Schema,
  Scope,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { Acme } from "./Acme.ts";
import type { Handle } from "./Ledger.ts";
import * as Mailbox from "./Mailbox.ts";
import * as Names from "./Names.ts";
import * as Ports from "./Ports.ts";
import * as Repository from "./Repository.ts";
import * as BundleCache from "../../test/support/BundleCache.ts";
import * as StageFiles from "../../test/support/StageFiles.ts";
import * as Supervised from "./Supervised.ts";

export interface Stack {
  /** The stage, or `attached`. */
  readonly name: string;
  readonly signIn: boolean;
  readonly apiUrl: string;
  readonly ingestUrl: string;
  /** Where the site and the dashboard are served. */
  readonly webUrl: string;
  /**
   * Where the control plane is served, on an origin of its own. Empty for
   * a stack someone else runs that was not given one.
   */
  readonly adminUrl: string;
  /** Present when this run started the stack. */
  readonly local: Option.Option<{
    readonly stage: string;
    readonly apiPort: number;
    readonly ingestPort: number;
    readonly webPort: number;
    readonly adminPort: number;
    readonly logFile: string;
    readonly pid: number;
  }>;
  /** The end of `alchemy dev`'s output, for a failure message. */
  readonly tail: (lines?: number) => Effect.Effect<string>;
}

/** The stack with sign-in off: a developer on their own machine. */
export class OpenStack extends Context.Service<OpenStack, Stack>()(
  "e2e/OpenStack",
) {}

/** The stack with sign-in on: an owner with a deployment. */
export class HostedStack extends Context.Service<HostedStack, Stack>()(
  "e2e/HostedStack",
) {}

/** The stack did not become ready. */
export class StackNotReady extends Schema.TaggedError<StackNotReady>()(
  "StackNotReady",
  { stage: Schema.String, message: Schema.String },
) {}

/** Alchemy served on other ports than the ones it was given. */
class PortClash extends Schema.TaggedError<PortClash>()("PortClash", {
  message: Schema.String,
}) {}

/** Clean-up left something behind. Reported, never thrown from a finalizer. */
export class LeftBehind extends Schema.TaggedError<LeftBehind>()("LeftBehind", {
  message: Schema.String,
}) {}

export interface Options {
  readonly signIn: boolean;
  /**
   * Addresses that may create an account, given the stage's name, which
   * each should carry (`addressFor`). The canary's own is added.
   */
  readonly allowlist?: (stage: string) => ReadonlyArray<string>;
  /** Extra variables for the stack: only for tests of the harness itself. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Rebuild a Worker when its source changes, as `bun run e2e:up` wants.
   * Otherwise each Worker is bundled once, or taken from the bundles of an
   * earlier stack built from the same source (`BundleCache.ts`), which is
   * most of a stack's start.
   */
  readonly followEdits?: boolean;
  /** How long `alchemy dev` gets to print `Done`. */
  readonly startTimeout?: Duration.Input;
}

const password = "correct horse battery staple";

/**
 * Where the stack with sign-in on sends account mail from. Any address
 * will do: the local simulator delivers nothing, it writes a file.
 */
const mailFrom = "noreply@mail.example.test";

/** The part of an address that names the stage: `+e2e-abcdefgh@`. */
export const mailTag = (stage: string) => `+${stage.replaceAll("_", "-")}@`;

/**
 * An address of the stage's own, such as
 * `person-0001+e2e-abcdefgh@example.com`: the mail to it is found, and
 * removed, by the stage's name.
 */
export const addressFor = (
  stage: string,
  name: string,
  domain = "example.com",
) => `${name}${mailTag(stage)}${domain}`;

/**
 * The retry schedule every stack this starts is given: the waits before each
 * retry, in seconds (`DURABLEHOOKS_RETRY_SECONDS`). 20 ms each, so a
 * journey sees a failing destination through to `failed` at once, waiting
 * for that and never for the clock.
 */
const retrySeconds = "0.02,0.02";

/**
 * How many times a stack this starts tries a destination that never
 * succeeds: the first attempt and one per wait of `retrySeconds`.
 */
export const attemptsUntilFailed = retrySeconds.split(",").length + 1;

/**
 * How often every stack this starts reports usage to its ledger, in seconds
 * (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`): every 50 ms, not every five
 * minutes, so a journey sees a webhook in the control plane's usage as
 * soon as it is sent.
 */
export const usageFlushSeconds = 0.05;

const StackOutput = Schema.fromJsonString(
  Schema.Struct({
    ingestUrl: Schema.String,
    apiUrl: Schema.String,
    webUrl: Schema.String,
    adminUrl: Schema.String,
  }),
);
const Token = Schema.Struct({ token: Schema.String });
const Created = Schema.Struct({ id: Schema.String });
const CreatedEnvironment = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
});

/**
 * Checks that nothing of the stage is left: its ports closed, and no file in
 * `.alchemy/`, neither one it can still be found by nor one of `removed`.
 * Waits a little for the ports, which close as the last process exits.
 */
export const verifyGone = (
  stage: string,
  ports: ReadonlyArray<number>,
  removed: ReadonlyArray<string> = [],
) =>
  Effect.gen(function* () {
    const stillOpen = Effect.filter(ports, (port) =>
      Effect.map(Ports.isClosed(port), (closed) => !closed),
    );
    const open = yield* stillOpen.pipe(
      Effect.repeat({
        until: (still) => still.length === 0,
        schedule: Schedule.spaced("100 millis"),
      }),
      Effect.timeoutOption("5 seconds"),
      Effect.andThen(stillOpen),
    );
    const files = [
      ...new Set([
        ...(yield* StageFiles.footprint(stage)),
        ...Mailbox.filesFor(mailTag(stage)),
        ...removed.filter((path) => existsSync(path)),
      ]),
    ];
    if (open.length > 0 || files.length > 0) {
      return yield* new LeftBehind({
        message: [
          `Stage ${stage} left something behind.`,
          ...open.map((port) => `  port ${port} is still open`),
          ...files.map((file) => `  ${file}`),
        ].join("\n"),
      });
    }
  });

/**
 * Removes the stage's files and the mail it sent, then checks nothing is
 * left; logs if not.
 */
const cleanUp =
  (stage: string, ports: ReadonlyArray<number>, startedAt: number) =>
  (entry: Handle) =>
    Effect.all([
      StageFiles.remove(stage, startedAt),
      Mailbox.removeFor(mailTag(stage)),
    ]).pipe(
      Effect.flatMap(([removed, mailed]) =>
        verifyGone(stage, ports, [...removed, ...mailed]),
      ),
      Effect.catchTag("LeftBehind", (error) =>
        Effect.andThen(entry.abandon, Effect.logError(error.message)),
      ),
    );

/**
 * The operator the hosted stack's control plane has: an address made up
 * for the tests, as every address here is, and the stage's own.
 */
export const operatorAddress = (stage: string) =>
  addressFor(stage, "operator", "example.test");

/** One attempt: a stage and four ports. Fails with `PortClash` to try again. */
const startOnce = (options: Options) =>
  Effect.gen(function* () {
    const acme = yield* Acme;
    const stage = `${Repository.stagePrefix}${yield* Names.word(8)}`;
    const ingestPort = yield* Ports.free;
    const apiPort = yield* Ports.free;
    // The site and the control plane each have a port of their own, so two
    // stacks never meet on the defaults, 4402 and 4403.
    const webPort = yield* Ports.free;
    const adminPort = yield* Ports.free;
    const canaryEmail = addressFor(stage, "canary");
    // The operator is on no sign-up list: an operator's address may always
    // sign up, which is how the first operator of a hosted stack gets in.
    const allowlist = [
      ...(options.allowlist?.(stage) ?? []),
      ...(options.signIn ? [canaryEmail] : []),
    ];

    const process = yield* Supervised.start({
      name: `alchemy dev ${stage}`,
      command: globalThis.process.execPath,
      args: ["alchemy", "dev", "--stage", stage],
      cwd: Repository.root,
      env: Supervised.scrubbedEnvironment({
        // Independent Alchemy processes otherwise contend for 1337 and
        // wait out the allocator's grace period for each internal Worker.
        // Keep the two ranges disjoint and below integration's 20000.
        ALCHEMY_DEV_PORT: String(
          (options.signIn ? 15000 : 10000) +
            20 * Math.floor(Math.random() * 249),
        ),
        DURABLEHOOKS_AUTH: options.signIn ? "true" : "false",
        ...(options.signIn
          ? {
              DURABLEHOOKS_CONNECTION_SIMULATOR: acme.url.replace(
                "localhost",
                "127.0.0.1",
              ),
            }
          : {}),
        DURABLEHOOKS_DEV_INGEST_PORT: String(ingestPort),
        DURABLEHOOKS_DEV_API_PORT: String(apiPort),
        DURABLEHOOKS_DEV_WEB_PORT: String(webPort),
        DURABLEHOOKS_DEV_ADMIN_PORT: String(adminPort),
        DURABLEHOOKS_SIGNUP_ALLOWLIST: allowlist.join(","),
        // Made into the stack's own Secrets Store secret, in the simulator.
        DURABLEHOOKS_OPERATORS: options.signIn ? operatorAddress(stage) : "",
        // Account mail, as the hosted service sends it: a code to confirm
        // an address, and one to reset a password.
        DURABLEHOOKS_MAIL_FROM: options.signIn ? mailFrom : "",
        // Every wait near zero, so no journey waits on the clock: two
        // retries 20 ms apart, so a failing destination is tried three
        // times and settles at once; usage reported every 50 ms; every
        // queue's batch handed over at once; `dh login` told as soon as
        // its code is approved; and a code mailed however soon after the
        // last (each refused on a deployed stage, `alchemy.run.ts`).
        DURABLEHOOKS_RETRY_SECONDS: retrySeconds,
        DURABLEHOOKS_USAGE_FLUSH_SECONDS: String(usageFlushSeconds),
        DURABLEHOOKS_QUEUE_BATCH_WAIT: "0 millis",
        DURABLEHOOKS_DEVICE_POLL_SECONDS: "0",
        DURABLEHOOKS_CODE_MAIL_INTERVAL: "0 millis",
        // Delivered to any address: the journeys' receivers, Acme's, are on
        // `localhost`, which a deployed stage never sends to.
        DURABLEHOOKS_DESTINATIONS: "any",
        ...(options.followEdits
          ? {}
          : { [BundleCache.setting]: BundleCache.directory }),
        ...options.env,
      }),
      marker: `--stage ${stage}`,
      stage,
      ports: [ingestPort, apiPort, webPort, adminPort],
      polite: "SIGINT",
      grace: "15 seconds",
      afterStop: cleanUp(
        stage,
        [ingestPort, apiPort, webPort, adminPort],
        Date.now(),
      ),
    });

    const notReady = (message: string) => new StackNotReady({ stage, message });

    // A stack that fails to deploy does not exit: `alchemy dev` waits for a
    // file to change and tries again. Its failure is a line, not an exit.
    const startTimeout = options.startTimeout ?? "3 minutes";
    const failed = process.line(/alchemy dev: run failed/, startTimeout).pipe(
      Effect.andThen(process.settled("500 millis", "5 seconds")),
      Effect.andThen(process.tail(40)),
      Effect.flatMap((tail) =>
        Effect.fail(
          notReady(
            `alchemy dev could not start the stack. The end of its output:\n${tail}`,
          ),
        ),
      ),
    );
    yield* Effect.raceFirst(
      process.line(/\bDone: \d+ succeeded/, startTimeout),
      failed,
    ).pipe(
      Effect.mapError((error) =>
        error._tag === "StackNotReady" ? error : notReady(error.message),
      ),
    );

    const served = yield* Effect.try({
      try: () =>
        readFileSync(
          join(
            Repository.alchemy,
            "state",
            "Durablehooks",
            stage,
            "__stack_output__.json",
          ),
          "utf8",
        ),
      catch: () =>
        notReady("alchemy dev printed Done but wrote no stack output."),
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(StackOutput)),
      Effect.mapError((error) => notReady(error.message)),
    );
    const apiUrl = `http://localhost:${apiPort}`;
    const ingestUrl = `http://localhost:${ingestPort}`;
    const webUrl = `http://localhost:${webPort}`;
    const adminUrl = `http://localhost:${adminPort}`;
    if (
      served.apiUrl !== apiUrl ||
      served.ingestUrl !== ingestUrl ||
      served.webUrl !== webUrl ||
      served.adminUrl !== adminUrl
    ) {
      return yield* new PortClash({
        message: `Stage ${stage} was given ${ingestUrl}, ${apiUrl}, ${webUrl} and ${adminUrl}, and serves on ${served.ingestUrl}, ${served.apiUrl}, ${served.webUrl} and ${served.adminUrl}.`,
      });
    }

    const http = yield* HttpClient.HttpClient;
    const answers = (url: string) =>
      http
        .get(url)
        .pipe(
          Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 50 }),
          Effect.asVoid,
        );
    yield* process
      .ready(
        "the API, ingest, the site and the control plane to answer",
        Effect.all([
          answers(`${apiUrl}${options.signIn ? "/api/auth/ok" : "/v1/whoami"}`),
          answers(`${ingestUrl}/`),
          answers(`${webUrl}/app`),
          answers(`${adminUrl}/`),
        ]),
        "20 seconds",
      )
      .pipe(Effect.mapError((error) => notReady(error.message)));

    // Where the canary goes in: an environment of its own.
    const json = <S extends Schema.Top>(
      schema: S,
      request: HttpClientRequest.HttpClientRequest,
    ) =>
      http
        .execute(request)
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        ) as Effect.Effect<S["Type"], unknown, S["DecodingServices"]>;
    const receiver = `canary-${stage}`;
    const routing = {
      destinations: { acme: { url: acme.hook(receiver) } },
      connections: [{ source: "canary", destination: "acme" }],
    };
    const address = yield* Effect.gen(function* () {
      if (!options.signIn) {
        const environment = yield* Names.environment;
        yield* json(
          Schema.Unknown,
          HttpClientRequest.put(
            `${apiUrl}/v1/environments/${environment}/routing`,
          ).pipe(HttpClientRequest.bodyJsonUnsafe(routing)),
        );
        return `${ingestUrl}/in/${environment}/canary`;
      }
      // Signing up gives no session until the code mailed to the address
      // is entered; entering it gives one.
      yield* json(
        Schema.Unknown,
        HttpClientRequest.post(`${apiUrl}/api/auth/sign-up/email`).pipe(
          HttpClientRequest.setHeader("origin", apiUrl),
          HttpClientRequest.bodyJsonUnsafe({
            name: "Canary",
            email: canaryEmail,
            password,
          }),
        ),
      );
      const { token } = yield* json(
        Token,
        HttpClientRequest.post(
          `${apiUrl}/api/auth/email-otp/verify-email`,
        ).pipe(
          HttpClientRequest.setHeader("origin", apiUrl),
          HttpClientRequest.bodyJsonUnsafe({
            email: canaryEmail,
            otp: yield* Mailbox.code(canaryEmail, "confirm"),
            password,
          }),
        ),
      );
      const signedIn = (request: HttpClientRequest.HttpClientRequest) =>
        HttpClientRequest.bearerToken(request, token);
      const workspace = yield* json(
        Created,
        signedIn(
          HttpClientRequest.post(`${apiUrl}/v1/workspaces`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ name: "Canary" }),
          ),
        ),
      );
      const environment = yield* json(
        CreatedEnvironment,
        signedIn(
          HttpClientRequest.post(
            `${apiUrl}/v1/workspaces/${workspace.id}/environments`,
          ).pipe(HttpClientRequest.bodyJsonUnsafe({ name: "canary" })),
        ),
      );
      yield* json(
        Schema.Unknown,
        signedIn(
          HttpClientRequest.put(
            `${apiUrl}/v1/environments/${environment.id}/routing`,
          ).pipe(HttpClientRequest.bodyJsonUnsafe(routing)),
        ),
      );
      return `${ingestUrl}/in/${environment.slug}/canary`;
    }).pipe(
      Effect.mapError((error) =>
        notReady(`The canary could not be set up: ${String(error)}`),
      ),
    );

    // Send canaries until one arrives soon after it was sent. One that the
    // sweep delivers comes 30 seconds late, and does not count.
    const Canary = Schema.fromJsonString(Schema.Struct({ canary: Schema.Int }));
    const consuming = Effect.gen(function* () {
      const sentAt = new Map<number, number>();
      let seen = 0;
      for (let canary = 1; canary <= 30; canary += 1) {
        sentAt.set(canary, DateTime.toEpochMillis(yield* DateTime.now));
        yield* acme.emit({ to: address, json: { canary } });
        const page = yield* acme.received(receiver, {
          wait: seen + 1,
          timeout: 3_000,
        });
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const fresh = page.requests.slice(seen);
        seen = page.count;
        for (const request of fresh) {
          const body = Schema.decodeUnknownOption(Canary)(
            Buffer.from(request.bodyBase64, "base64").toString("utf8"),
          );
          const sent = Option.isSome(body)
            ? sentAt.get(body.value.canary)
            : undefined;
          if (sent !== undefined && now - sent < 20_000) {
            return canary;
          }
        }
      }
      return yield* Effect.fail(
        notReady("No canary webhook was delivered through the queue."),
      );
    });
    yield* process
      .ready("the dispatcher to consume the queue", consuming, "2 minutes")
      .pipe(
        Effect.mapError((error) =>
          error._tag === "StackNotReady" ? error : notReady(error.message),
        ),
      );

    const stack: Stack = {
      name: stage,
      signIn: options.signIn,
      apiUrl,
      ingestUrl,
      webUrl,
      adminUrl,
      local: Option.some({
        stage,
        apiPort,
        ingestPort,
        webPort,
        adminPort,
        logFile: process.logFile,
        pid: process.pid,
      }),
      tail: process.tail,
    };
    return stack;
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Starts a stack, and stops and removes it when the scope closes. An attempt
 * whose ports were taken is closed at once and another is made.
 */
export const start = Effect.fn("LocalStack.start")(function* (
  options: Options,
) {
  const parent = yield* Effect.scope;
  return yield* Effect.gen(function* () {
    const attempt = yield* Scope.fork(parent);
    return yield* startOnce(options).pipe(
      Scope.provide(attempt),
      Effect.tapError(() => Scope.close(attempt, Exit.void)),
    );
  }).pipe(
    Effect.retry({ while: (error) => error._tag === "PortClash", times: 3 }),
    Effect.catchTag("PortClash", (error) =>
      Effect.fail(new StackNotReady({ stage: "-", message: error.message })),
    ),
  );
});

/**
 * A stack someone else runs, at `DURABLEHOOKS_E2E_<PREFIX>_API_URL`,
 * `..._INGEST_URL`, `..._WEB_URL` and, if it has one to test,
 * `..._ADMIN_URL`. Nothing is started, checked for clean-up or removed.
 */
export const attached = (prefix: string, signIn: boolean) =>
  Effect.gen(function* () {
    const apiUrl = yield* Config.String(`DURABLEHOOKS_E2E_${prefix}_API_URL`);
    const ingestUrl = yield* Config.String(
      `DURABLEHOOKS_E2E_${prefix}_INGEST_URL`,
    );
    const webUrl = yield* Config.String(`DURABLEHOOKS_E2E_${prefix}_WEB_URL`);
    const adminUrl = yield* Config.String(
      `DURABLEHOOKS_E2E_${prefix}_ADMIN_URL`,
    ).pipe(Config.withDefault(""));
    const stack: Stack = {
      name: "attached",
      signIn,
      apiUrl: apiUrl.replace(/\/+$/, ""),
      ingestUrl: ingestUrl.replace(/\/+$/, ""),
      webUrl: webUrl.replace(/\/+$/, ""),
      adminUrl: adminUrl.replace(/\/+$/, ""),
      local: Option.none(),
      tail: () => Effect.succeed(`(attached to ${apiUrl}: no output here)`),
    };
    return stack;
  });

export const openLocal = Layer.effect(OpenStack, start({ signIn: false }));

export const hostedLocal = (
  allowlist: (stage: string) => ReadonlyArray<string>,
) => Layer.effect(HostedStack, start({ signIn: true, allowlist }));

export const hostedAttached = Layer.effect(
  HostedStack,
  attached("HOSTED", true),
);
