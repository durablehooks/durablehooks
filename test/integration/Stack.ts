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
 * which of its scheduled checks ran.
 */
import { afterAll as restoreAfterFile } from "bun:test";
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
import Durablehooks from "../../alchemy.run.ts";
import * as StageFiles from "../support/StageFiles.ts";

/** The logical id of the Worker that hosts the environment objects. */
const objectHost = "EnvironmentHost";

/** The notifier's logical id: a test reads what its scheduled jobs logged. */
const notifier = "Notifier";

/**
 * The file's test API, and the stack: its addresses (ingest, the API, the
 * web Worker and the admin Worker) and what the environment object has
 * logged so far. `redeploy` deploys the stack again, in place, for a file
 * that changes a setting the stack reads when it is planned (the keyring,
 * in `secrets-key.test.ts`) and sees the stack take it.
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
  } = {},
) => {
  // Set, or unset, and put back when the file ends, as every variable a
  // file sets is.
  setting("DURABLEHOOKS_CANARY_URL", options.canary?.url);
  setting("DURABLEHOOKS_CANARY_TOKEN", options.canary?.token);
  setting("DURABLEHOOKS_SLACK_BOT_TOKEN", options.slack?.token);
  setting("DURABLEHOOKS_SLACK_API_URL", options.slack?.apiUrl);
  // Notices are gathered for five seconds when deployed; a test that waits
  // for one would wait that out each time.
  setting("DURABLEHOOKS_NOTICE_BATCH_WAIT", "100 millis");
  const { test, beforeAll, afterAll, deploy, destroy } = harness();
  const stack = beforeAll(
    Effect.gen(function* () {
      const objectLog = yield* captureResourceLog(objectHost);
      const notifierLog = yield* captureResourceLog(notifier);
      const urls = yield* deploy(Durablehooks);
      return { ...urls, objectLog, notifierLog };
    }),
  );
  afterAll(destroy(Durablehooks));
  // The environment as it is now: a test's configuration is read from the
  // environment once, the first time it is asked, and kept for the test,
  // so a setting changed between two deploys in one test would not reach
  // the second.
  const redeploy = Effect.suspend(() =>
    deploy(Durablehooks).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv(),
      ),
    ),
  );
  return { test, stack, redeploy };
};

/**
 * The test API of `@alchemy.run/test`, for a file that deploys a stack in
 * this process, with what every local stack under test is deployed with:
 * built as a deploy builds it whatever the shell says (no devtools), and
 * delivering to any address, unlike a deploy, since every file's receivers
 * are on `localhost` (`destinations.test.ts` sets `public` itself). `make`
 * deploys the whole stack with it; a file that deploys a stack of its own
 * (`usage-object.test.ts`) takes it here, never from `Test.make`.
 *
 * Both are set with `setting`, so put back when the file ends. Set any
 * other way, they would hold for the files after it, and a file that
 * forgot one would pass or fail by where it fell in the run: that file's
 * deliveries to `localhost` were refused as not public when it ran alone
 * or first, and sent when another file had set `any` before it.
 */
export const harness = () => {
  setting("DURABLEHOOKS_DEVTOOLS", "false");
  setting("DURABLEHOOKS_DESTINATIONS", "any");
  return Test.make({ providers: Cloudflare.providers(), dev: true });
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
 *
 * What is put back is what was there before the file first set the
 * variable, however many times it sets it (`harness` and the file itself
 * may both), so the order the file's restores run in does not matter.
 */
export const setting = (name: string, value: string | undefined): void => {
  if (!beforeFile.has(name)) {
    const before = process.env[name];
    beforeFile.set(name, before);
    restoreAfterFile(() => {
      beforeFile.delete(name);
      if (before === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = before;
      }
    });
  }
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
};

/** Each variable the running file has set, and what it was before. */
const beforeFile = new Map<string, string | undefined>();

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

/** Waits for a delivery to stop being pending, for up to 20 seconds. */
export const settled = (
  api: Effect.Success<ReturnType<typeof client>>,
  environmentId: EnvironmentId.EnvironmentId,
  deliveryId: DeliveryId,
) =>
  api.deliveries.get({ params: { environmentId, deliveryId } }).pipe(
    Effect.flatMap((detail): Effect.Effect<DeliveryDetail, "pending"> =>
      detail.delivery.status === "pending"
        ? Effect.fail("pending")
        : Effect.succeed(detail),
    ),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
  );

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
