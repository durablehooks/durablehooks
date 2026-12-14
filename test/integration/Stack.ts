/**
 * What every integration test file sets up the same way: the stack of its
 * lane (`Lanes.ts`), deployed once for the lane's files, and the few calls
 * the tests make on it in common.
 *
 * The lane's settings are in the environment before any file is loaded
 * (`preload.ts`), and no file changes them: a file that counts on an
 * address being an operator's, or on the sign-up list, names it to `make`,
 * which fails if its lane does not have it. Only a lane of one file reads
 * a canary or stands in for Slack's Web API, given to `make` here, since
 * their stand-ins are the file's own: every other lane's stack has no
 * canary, and its notifier posts nothing. Which channels notices go to is
 * not a setting: the file chooses them in the control plane, as an
 * operator does.
 *
 * The stack's processes and logs belong to the lane, not to a file: the
 * environment object's console is captured from before the deploy
 * (`objectLog`), so a test can see what the object said: that an instance
 * started, which is how an eviction is told apart from a socket that was
 * merely quiet. The notifier's is too (`notifierLog`), so a test can see
 * which of its scheduled checks ran, and so is the alerter's
 * (`alerterLog`), so a test can see an alert it refused. Each holds what
 * every file of the lane made happen, so a test reads it for its own
 * environment.
 */
import { beforeAll as beforeFile, test as bunTest } from "bun:test";
import type { TestOptions } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Core from "@alchemy.run/test/Core";
import { Api } from "@durablehooks/api/Api";
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import {
  ConfigProvider,
  Duration,
  Effect,
  Exit,
  Schedule,
  Schema,
  Scope,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Alchemy from "alchemy";
import Durablehooks, {
  options as stackOptions,
  provided,
  workers,
} from "../../alchemy.run.ts";
import * as StageFiles from "../support/StageFiles.ts";
import * as Budget from "./Budget.ts";
import * as Lanes from "./Lanes.ts";
import ObjectProbe from "./ObjectProbe.ts";

/** The logical id of the Worker that hosts the environment objects. */
const objectHost = "EnvironmentHost";

/** The notifier's logical id: a test reads what its scheduled jobs logged. */
const notifier = "Notifier";

/** The alerter's: a test reads that it refused an alert, and why. */
const alerter = "Alerter";

/**
 * The stack with `ObjectProbe` beside its Workers, for a lane whose files
 * set up what the API would refuse (`probe` in `Lanes.ts`). Named as the
 * stack is, so the preload finds what it leaves.
 */
const Probed = Alchemy.Stack(
  "Durablehooks",
  stackOptions,
  provided(
    Effect.gen(function* () {
      const urls = yield* workers;
      const probe = yield* ObjectProbe;
      return { ...urls, probeUrl: probe.url.as<string>() };
    }),
  ),
);

/** What a file may ask of its lane's stack beyond the lane's settings. */
export interface Options {
  readonly polar?: string;
  /** The canary the admin Worker reads: its origin and its token. */
  readonly canary?: { readonly url: string; readonly token: string };
  /**
   * The Slack app the notifier posts as, and the admin Worker lists the
   * channels of: its bot token, and the stand-in for Slack's Web API it
   * is sent to.
   */
  readonly slack?: {
    readonly token: string;
    readonly apiUrl: string;
  };
  /** Addresses the file counts on being on the operators' list. */
  readonly operators?: ReadonlyArray<string>;
  /** Addresses the file counts on being on the sign-up list. */
  readonly signUp?: ReadonlyArray<string>;
}

/** The settings `options` adds to the lane's, set or unset. */
const settingsOf = (
  options: Options,
): Readonly<Record<string, string | undefined>> => ({
  DURABLEHOOKS_POLAR_SIMULATOR: options.polar,
  DURABLEHOOKS_CANARY_URL: options.canary?.url,
  DURABLEHOOKS_CANARY_TOKEN: options.canary?.token,
  DURABLEHOOKS_SLACK_BOT_TOKEN: options.slack?.token,
  DURABLEHOOKS_SLACK_API_URL: options.slack?.apiUrl,
});

/**
 * The configuration a deploy reads: this process's environment, which
 * holds the lane's settings, and `extra` over it, without changing the
 * environment. Read afresh for each deploy: a test's configuration is read
 * once, the first time it is asked, and kept.
 */
const configWith = (extra: Readonly<Record<string, string | undefined>>) => {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...process.env, ...extra })) {
    if (value !== undefined) env[name] = value;
  }
  return ConfigProvider.fromEnv({ env });
};

/** An address as a list of them is compared: trimmed and in lower case. */
const listed = (setting: string): ReadonlyArray<string> =>
  (process.env[setting] ?? "")
    .split(",")
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== "");

const options = { providers: Cloudflare.providers(), dev: true };

type Extra = Readonly<Record<string, string | undefined>>;

/**
 * Deploys the lane's stack with `extra` over the lane's settings, and
 * starts reading its Workers' logs first. `again` deploys it once more, in
 * place, for `redeploy`.
 */
const deployLane = (scope: Scope.Scope, extra: Extra) => {
  const probe = (Lanes.lanes[Lanes.current()] as Lanes.Lane).probe === true;
  const deploy = Core.makeDeploy(options, scope);
  const again = (more: Extra) =>
    (probe
      ? deploy(Probed)
      : Effect.map(deploy(Durablehooks), (urls) => ({ ...urls, probeUrl: "" }))
    ).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, configWith(more)),
    );
  return Effect.gen(function* () {
    const objectLog = yield* Core.captureResourceLog(objectHost);
    const notifierLog = yield* Core.captureResourceLog(notifier);
    const alerterLog = yield* Core.captureResourceLog(alerter);
    const urls = yield* again(extra);
    return {
      urls: { ...urls, objectLog, notifierLog, alerterLog },
      again,
      stack: probe ? Probed : Durablehooks,
    };
  });
};

type Deployment = Effect.Success<ReturnType<typeof deployLane>>;

/** The lane's runtime: one per process, so one per lane. */
interface Lane {
  /** What the first file asked for beyond the lane's settings. */
  readonly asked: string;
  readonly extra: Extra;
  /** Runs an effect in the lane's scope, ended before Bun's timeout. */
  readonly run: <A>(effect: Core.TestEffect<A>, timeout?: number) => Promise<A>;
  readonly deployment: Promise<Deployment>;
}

let lane: Lane | undefined;

/** Bun's timeout less this, so an effect is interrupted before Bun gives up. */
const deadlineMargin = 5_000;

/**
 * The lane's runtime, made the first time a file asks: `@alchemy.run/test`'s,
 * built as its `Test.make` builds one, but for the lane: `Test.make` ties
 * its scope, and the stack's processes with it, to the file that calls it.
 * The stack is deployed in a scope that outlives every file, and the
 * preload destroys it once the lane's files have run (`Lanes.close`).
 */
const start = (extra: Extra, asked: string): Lane => {
  const scope = Scope.makeUnsafe("sequential");
  const sidecar = Core.makeSidecarHandle(options);
  const run = <A>(effect: Core.TestEffect<A>, timeout?: number) =>
    Core.run(
      timeout === undefined || timeout <= deadlineMargin * 2
        ? effect
        : effect.pipe(
            Effect.timeout(Duration.millis(timeout - deadlineMargin)),
          ),
      options,
      scope,
      sidecar,
    );
  const deployment = run(deployLane(scope, extra));
  // Read by the files' `beforeAll`; this keeps a failed deploy from being
  // reported a second time as unhandled.
  deployment.catch(() => undefined);
  const closeScope = Scope.close(scope, Exit.void).pipe(Effect.ignore);
  Lanes.onClose(async () => {
    try {
      const deployed = await deployment.catch(() => undefined);
      if (deployed !== undefined) {
        await run(
          Core.destroy(options, deployed.stack, { scope }).pipe(
            Effect.ensuring(closeScope),
          ),
        );
      }
    } finally {
      await Effect.runPromise(closeScope);
      if (sidecar !== undefined) await Effect.runPromise(sidecar.close);
    }
  });
  return { asked, extra, run, deployment };
};

/**
 * The file's test API, and its lane's stack: its addresses (ingest, the
 * API, the web Worker and the admin Worker, and `probeUrl` in a lane with
 * `ObjectProbe`) and what the stack's Workers have logged so far.
 * `redeploy` deploys the stack again, in place, with settings given over
 * the lane's, for a file that sees the stack take a setting it reads when
 * it is planned (the keyring, in `secrets-key.test.ts`): only in a lane of
 * its own, since the stack then stays as it left it.
 */
export const make = (fileOptions: Options = {}) => {
  const name = Lanes.current();
  for (const [setting, wanted] of [
    ["DURABLEHOOKS_OPERATORS", fileOptions.operators ?? []],
    ["DURABLEHOOKS_SIGNUP_ALLOWLIST", fileOptions.signUp ?? []],
  ] as const) {
    const has = listed(setting);
    const missing = wanted.filter(
      (address) => !has.includes(address.trim().toLowerCase()),
    );
    if (missing.length > 0) {
      throw new Error(
        `The lane ${name} does not have ${missing.join(", ")} in ${setting}: add them to its settings in test/integration/Lanes.ts.`,
      );
    }
  }
  const extra = settingsOf(fileOptions);
  const asked = JSON.stringify(extra);
  if (lane !== undefined && lane.asked !== asked) {
    throw new Error(
      `A file of the lane ${name} asks its stack for a canary or Slack that another file did not: give it a lane of its own in test/integration/Lanes.ts.`,
    );
  }
  const current = (lane ??= start(extra, asked));
  // The first file of the lane waits here, before its tests, for the
  // deploy, which is left out of every test's budget; the others find it
  // done.
  beforeFile(() => current.deployment.then(() => undefined), 300_000);
  const stack = Effect.promise(() =>
    current.deployment.then((deployed) => deployed.urls),
  );
  const test = (
    title: string,
    effect: Core.TestEffect<void>,
    testOptions?: TestOptions,
  ) => {
    const timeout =
      typeof testOptions === "number" ? testOptions : testOptions?.timeout;
    bunTest(title, () => current.run(effect, timeout), testOptions);
  };
  // A file that never signs its operator out can share one real session.
  // The deployment hook above finishes first. Bound sign-in separately so
  // the first test (including a test selected by name) need not pay for it.
  const operatorSession = (authenticate: Core.TestEffect<string>) => {
    let cookie: string;
    beforeFile(async () => {
      cookie = await current.run(authenticate);
    }, Budget.budgetMillis);
    return Effect.sync(() => cookie);
  };
  const redeploy = (more: Extra) =>
    // A deploy is left out of the test's budget (`Budget.ts`).
    Budget.outsideBudget(
      Effect.flatMap(
        Effect.promise(() => current.deployment),
        (deployed) => deployed.again({ ...current.extra, ...more }),
      ),
    );
  return { test, stack, redeploy, operatorSession };
};

/** Every test takes this long at most. */
export const timeout = { timeout: 120_000 };

/** Runs an effect that needs randomness, with the platform's. */
export const random = <A, E>(
  effect: Effect.Effect<A, E, SecureRandom.SecureRandom>,
) => Effect.provide(effect, SecureRandom.layerWebCrypto);

/** A new environment, so a test's object, and its data, are its own. */
export const newEnvironment = random(EnvironmentId.generate);

/** The API's typed client, at an address. */
export const client = (baseUrl: string) => HttpApiClient.make(Api, { baseUrl });

/** What ingest answers a webhook it stored. */
const Accepted = Schema.Struct({
  id: RequestId,
  deliveries: Schema.Array(DeliveryId),
});
const decodeAccepted = Schema.decodeUnknownEffect(Accepted);

/**
 * Posts a webhook to ingest, at `/in/<address><path>`, as a provider would
 * (a Stripe-like signature header and a JSON body unless told otherwise),
 * and reads what ingest answered. Anything but a stored webhook is a
 * defect: a test that means to be refused calls ingest itself.
 */
export const post = (
  ingestUrl: string,
  address: string,
  path: string,
  options: {
    readonly body?: Uint8Array;
    readonly contentType?: string;
    readonly headers?: Record<string, string>;
  } = {},
) =>
  HttpClient.execute(
    HttpClientRequest.post(`${ingestUrl}/in/${address}${path}`).pipe(
      HttpClientRequest.setHeaders(
        options.headers ?? { "stripe-signature": "t=1,v1=abc" },
      ),
      HttpClientRequest.bodyUint8Array(
        options.body ?? new TextEncoder().encode("{}"),
        options.contentType ?? "application/json",
      ),
    ),
  ).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(decodeAccepted),
    Effect.orDie,
  );

/**
 * How often a test reads again what it waits for, and for how long at
 * most. A read is a call to the local stack, a few milliseconds, so a
 * test learns of what it waits for within one of these of its happening;
 * the bound is only for a test whose event never comes.
 */
const pollEvery = "20 millis";
const pollFor = 1_000;

/** A value as a failure says it last read it, as far as it can be written. */
const lastRead = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

/**
 * Reads `read` again until `until` holds of what it answers, and answers
 * that; dies saying `what`, and what it last read (a delivery's attempts
 * say why it was not sent), if it never does, within 20 seconds. For an
 * event the stack offers no way to be told of: where it does (a watcher's
 * rows, a socket's next frame, a mail written), wait on that instead.
 */
export const eventually = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  until: (value: A) => boolean,
  what: string,
): Effect.Effect<A, never, R> =>
  read.pipe(
    Effect.orDie,
    Effect.flatMap((value) =>
      until(value)
        ? Effect.succeed(value)
        : Effect.fail(`${what}; last read: ${lastRead(value)}`),
    ),
    Effect.retry({ schedule: Schedule.spaced(pollEvery), times: pollFor }),
    Effect.orDie,
  );

/** Waits for a delivery to stop being pending. */
export const settled = (
  api: Effect.Success<ReturnType<typeof client>>,
  environmentId: EnvironmentId.EnvironmentId,
  deliveryId: DeliveryId,
) =>
  eventually(
    api.deliveries.get({ params: { environmentId, deliveryId } }),
    (detail): detail is DeliveryDetail => detail.delivery.status !== "pending",
    `delivery ${deliveryId} is still pending`,
  );

/**
 * Calls `ObjectProbe` (`Stack.make({ probe: true })`): its status and the
 * text it answered.
 */
export const probe = (probeUrl: string, path: string, body: unknown = {}) =>
  Effect.promise(async () => {
    const response = await fetch(`${probeUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  });

/** What the object logs each time an instance of it starts, before its id. */
const startedLine = "environment object started: ";

/**
 * The identifiers the environment's object may have in this stage. The
 * object knows only its own identifier, which workerd derives from the
 * name it is addressed by (the environment's) and the namespace's unique
 * key, `<host Worker's name>-Environment`, as it derives the file name it
 * stores the object in (`StageFiles.durableObjectFile`). The host Worker's
 * name is random, so it is read from the stage's state.
 */
const objectIdsOf = (environmentId: EnvironmentId.EnvironmentId) =>
  [
    ...StageFiles.remember(Test.defaultStage(), StageFiles.noNames()).workers,
  ].map((worker) =>
    StageFiles.durableObjectFile(`${worker}-Environment`, environmentId),
  );

/**
 * How many instances of an environment's object have started so far, by
 * the object's log: each start after the first is an eviction survived.
 */
export const startsOf = (
  objectLog: Effect.Effect<string>,
  environmentId: EnvironmentId.EnvironmentId,
) =>
  Effect.map(objectLog, (log) => {
    const lines = objectIdsOf(environmentId).map((id) => `${startedLine}${id}`);
    return log
      .split("\n")
      .filter((line) => lines.some((started) => line.includes(started))).length;
  });

/**
 * Reads an environment object's own SQLite file, as the local runtime
 * keeps it (`test/support/StageFiles.ts`), from outside and read-only: what
 * is stored is seen as it is, not as the object reports it.
 */
const readObject = <A>(environmentId: string, read: (db: Database) => A): A => {
  const { workers } = StageFiles.remember(
    Test.defaultStage(),
    StageFiles.noNames(),
  );
  const local = join(StageFiles.alchemy, "local");
  const namespace = readdirSync(local).find((name) =>
    [...workers].some((worker) => name === `${worker}-Environment`),
  );
  if (namespace === undefined) {
    throw new Error("the environment objects' storage was not found");
  }
  const file = join(
    local,
    namespace,
    `${StageFiles.durableObjectFile(namespace, environmentId)}.sqlite`,
  );
  if (!existsSync(file)) {
    throw new Error(`no storage at ${file}`);
  }
  const db = new Database(file, { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
};

const tableNames = (db: Database) =>
  db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);

/** The tables in an environment object's own SQLite file: what a purge leaves. */
export const tablesOf = (environmentId: string): ReadonlyArray<string> =>
  readObject(environmentId, tableNames);

/**
 * The keys an environment object keeps in its key-value storage
 * (`_cf_KV`): how a test sees which of the alarm's askers still has a time
 * (`apps/environment/src/Alarm.ts`), which nothing the object answers says.
 */
export const storedKeysOf = (environmentId: string): ReadonlyArray<string> =>
  readObject(environmentId, (db) =>
    tableNames(db).includes("_cf_KV")
      ? db
          .query<{ key: string }, []>("SELECT key FROM _cf_KV ORDER BY key")
          .all()
          .map((row) => row.key)
      : [],
  );
