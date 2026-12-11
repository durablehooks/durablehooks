/**
 * What every integration test file sets up the same way: the stack
 * deployed in this process before the file's tests and destroyed after
 * them, and the few calls the tests make on it in common.
 *
 * Each file sets `DURABLEHOOKS_AUTH` itself, before calling `make`: the
 * stack reads it when it is deployed, and which way it is set is what the
 * file is about. The ports are chosen in `preload.ts`, once per run.
 *
 * A file that reads a canary says where it is (`canary`), and every other
 * file is deployed with none: the files share one process, so the settings
 * one file set would otherwise reach the next. Slack is the same: a file
 * that stands in for its Web API says where, with the app's token
 * (`slack`), and every other file's notifier posts nothing. Which channels
 * notices go to is not a setting: the file chooses them in the control
 * plane, as an operator does.
 *
 * The environment object's console is captured from before the deploy
 * (`objectLog`), so a test can see what the object said: that an instance
 * started, which is how an eviction is told apart from a socket that was
 * merely quiet. The notifier's is too (`notifierLog`), so a test can see
 * which of its scheduled checks ran, and so is the alerter's
 * (`alerterLog`), so a test can see an alert it refused.
 */
import { afterAll as restoreAfterFile } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { captureResourceLog } from "@alchemy.run/test/Core";
import { Api } from "@durablehooks/api/Api";
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { ConfigProvider, Effect, Schedule, Schema } from "effect";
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
import ObjectProbe from "./ObjectProbe.ts";

/** The logical id of the Worker that hosts the environment objects. */
const objectHost = "EnvironmentHost";

/** The notifier's logical id: a test reads what its scheduled jobs logged. */
const notifier = "Notifier";

/** The alerter's: a test reads that it refused an alert, and why. */
const alerter = "Alerter";

/**
 * The waits every file's stack runs with unless the file sets its own: a
 * queue's batch handed over at once, two retries 20 ms apart, usage
 * reported every 50 ms, `dh login` told at once, and a code mailed to an
 * address however soon after the last. Timing rules are proven in unit
 * tests with a test clock; a stack under test proves only the wiring, by
 * waiting for what happens, never for the clock (`alchemy.run.ts` refuses
 * each on a deployed stage).
 */
export const nearZero = {
  DURABLEHOOKS_QUEUE_BATCH_WAIT: "0 millis",
  DURABLEHOOKS_RETRY_SECONDS: "0.02,0.02",
  DURABLEHOOKS_USAGE_FLUSH_SECONDS: "0.05",
  DURABLEHOOKS_DEVICE_POLL_SECONDS: "0",
  DURABLEHOOKS_CODE_MAIL_INTERVAL: "0 millis",
} as const;

/**
 * The stack with `ObjectProbe` beside its Workers, for a file that sets up
 * what the API would refuse. Named as the stack is, so the preload finds
 * what it leaves.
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

/**
 * The variables the file being run has set with `setting`, which `make`
 * leaves as the file set them.
 */
const chosen = new Set<string>();

/**
 * The file's test API, and the stack: its addresses (ingest, the API, the
 * web Worker and the admin Worker) and what the environment object has
 * logged so far. `redeploy` deploys the stack again, in place, for a file
 * that changes a setting the stack reads when it is planned (the keyring,
 * in `secrets-key.test.ts`) and sees the stack take it. With `probe`, the
 * stack has `ObjectProbe` too, at `probeUrl`.
 */
export const make = (
  options: {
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
    /** `ObjectProbe` beside the Workers (`probeUrl`). */
    readonly probe?: boolean;
  } = {},
) => {
  // Built as a deploy builds it, whatever the shell running the tests says.
  process.env["DURABLEHOOKS_DEVTOOLS"] = "false";
  // Delivered to any address, unlike a deploy: every file's receivers are
  // on `localhost`. `destinations.test.ts` sets it to `public` itself.
  if (!chosen.has("DURABLEHOOKS_DESTINATIONS")) {
    setting("DURABLEHOOKS_DESTINATIONS", "any");
  }
  // Set, or unset, and put back when the file ends, as every variable a
  // file sets is.
  setting("DURABLEHOOKS_CANARY_URL", options.canary?.url);
  setting("DURABLEHOOKS_CANARY_TOKEN", options.canary?.token);
  setting("DURABLEHOOKS_SLACK_BOT_TOKEN", options.slack?.token);
  setting("DURABLEHOOKS_SLACK_API_URL", options.slack?.apiUrl);
  // Every wait near zero, so no test waits on the clock: a file that
  // proves a wait's length sets its own (`setting`, before this).
  for (const [name, value] of Object.entries(nearZero)) {
    if (!chosen.has(name)) {
      setting(name, value);
    }
  }
  const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
    providers: Cloudflare.providers(),
    dev: true,
  });
  const deployed = options.probe
    ? deploy(Probed)
    : Effect.map(deploy(Durablehooks), (urls) => ({ ...urls, probeUrl: "" }));
  const stack = beforeAll(
    Effect.gen(function* () {
      const objectLog = yield* captureResourceLog(objectHost);
      const notifierLog = yield* captureResourceLog(notifier);
      const alerterLog = yield* captureResourceLog(alerter);
      const urls = yield* deployed;
      return { ...urls, objectLog, notifierLog, alerterLog };
    }),
  );
  afterAll(options.probe ? destroy(Probed) : destroy(Durablehooks));
  // The environment as it is now: a test's configuration is read from the
  // environment once, the first time it is asked, and kept for the test,
  // so a setting changed between two deploys in one test would not reach
  // the second.
  // A deploy is left out of the test's budget (`Budget.ts`).
  const redeploy = Budget.outsideBudget(
    Effect.suspend(() =>
      deployed.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv(),
        ),
      ),
    ),
  );
  return { test, stack, redeploy };
};

/**
 * Sets a variable the stack reads when it is deployed, or unsets it when
 * `value` is undefined, for the file that calls this and no other, and
 * puts back what was there when the file's tests end.
 *
 * Every file of the layer runs in one process, one after another, in an
 * order that is not the same on every machine. A variable set and left
 * would still be set for whichever files happen to come after: a usage
 * file's one-second reports once kept the relay file's object from ever
 * being evicted, on CI only. `DURABLEHOOKS_AUTH` is the exception, since
 * every file sets it.
 */
export const setting = (name: string, value: string | undefined): void => {
  chosen.add(name);
  const before = process.env[name];
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
  restoreAfterFile(() => {
    chosen.delete(name);
    if (before === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = before;
    }
  });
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

/**
 * Reads `read` again until `until` holds of what it answers, and answers
 * that; dies saying `what` if it never does, within 20 seconds. For an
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
      until(value) ? Effect.succeed(value) : Effect.fail(what),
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
 * The tables in an environment object's own SQLite file, as the local
 * runtime keeps it (`test/support/StageFiles.ts`): read from outside, so
 * what a purge leaves is seen as it is, not as the object reports it.
 */
export const tablesOf = (environmentId: string): ReadonlyArray<string> => {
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
    return db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
  } finally {
    db.close();
  }
};
