/**
 * Acme's one Worker: the wiring, and nothing else.
 *
 * Each minute a cron tick checks what is due and prunes
 * (`application/Tick.ts`); it sends nothing. Events are sent only by a run,
 * when someone asks for one (`POST /runs`, `application/Run.ts`). Its
 * routes are the receivers the service delivers to (`/hooks/<receiver>`),
 * `POST /tick`, and the canary contract (`GET /report`, `/events`,
 * `/events/:eventId`, `POST /runs`), all but the receivers behind the
 * report token.
 *
 * At the end of each tick it tells a Slack channel what changed
 * (`application/Telling.ts`), when `ACME_SLACK_WEBHOOK_URL` is set.
 *
 * Its settings are read here, in the outer Effect, where Alchemy binds what
 * is read to the deployed Worker; every `Config` read here is bound as a
 * secret. The signing secret is not a setting: the stack makes a random one
 * and keeps it in its state (`acme.run.ts`), and it is read from the
 * Worker's environment. Acme's own address, which its routing names, is
 * Alchemy's `Worker.URL`; while the stack is planned there is none.
 *
 * The services are built once per isolate, so what `Target` keeps (where
 * to send, the routing confirmed) lasts from one run to the next.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext, Stage } from "alchemy";
import {
  Config,
  ConfigProvider,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Scope,
} from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { Etag, FetchHttpClient, HttpPlatform, HttpRouter } from "effect/http";
import * as LedgerD1 from "./adapters/LedgerD1.ts";
import { LedgerDatabase } from "./adapters/LedgerDatabase.ts";
import * as ServiceHttp from "./adapters/ServiceHttp.ts";
import * as SlackHttp from "./adapters/SlackHttp.ts";
import * as ToldD1 from "./adapters/ToldD1.ts";
import { FetchBudgetFromString } from "./application/Budget.ts";
import { DestinationSecrets } from "./application/DestinationSecrets.ts";
import * as Heard from "./application/Heard.ts";
import { refusal, Settings, slackRefusal } from "./application/Settings.ts";
import { Target } from "./application/Target.ts";
import * as Tick from "./application/Tick.ts";
import { documentedSeconds, WaitsFromString } from "./domain/RetryWaits.ts";
import * as CanaryHandlers from "./http/CanaryHandlers.ts";
import * as Hooks from "./http/Hooks.ts";
import * as LedgerResource from "./LedgerResource.ts";

/** The name the stack binds the signing secret under. */
export const signingSecretBinding = "ACME_SIGNING_SECRET";

/** The port Acme is served on locally: 4710, unless `ACME_DEV_PORT` says otherwise. */
const devPort = Config.Number("ACME_DEV_PORT").pipe(Config.withDefault(4710));

/**
 * On `prod` the Worker is named `acme`, so its `workers.dev` address is
 * short; every other stage keeps the name Alchemy derives.
 */
const named = Effect.serviceOption(Stage).pipe(
  Effect.map((stage) =>
    Option.contains(stage, "prod") ? { name: "acme" } : {},
  ),
);

const read = Config.all({
  apiUrl: Config.String("ACME_API_URL"),
  environmentId: Config.String("ACME_ENVIRONMENT_ID"),
  apiKey: Config.option(Config.Redacted("ACME_API_KEY")),
  reportToken: Config.Redacted("ACME_REPORT_TOKEN"),
  retryWaits: Config.schema(WaitsFromString, "ACME_RETRY_SECONDS").pipe(
    Config.withDefault(documentedSeconds),
  ),
  fetchBudget: Config.schema(FetchBudgetFromString, "ACME_FETCH_BUDGET").pipe(
    Config.withDefault(40),
  ),
  slackWebhookUrl: Config.option(Config.Redacted("ACME_SLACK_WEBHOOK_URL")),
});

/**
 * The settings, refused whole if the key would be sent in the clear, or if
 * the Slack webhook is not Slack's. An empty webhook is none, as GitHub
 * passes a secret that is not set.
 */
const settings = read.pipe(
  Config.flatMap((given) => {
    const webhook = Option.getOrNull(
      Option.filter(
        given.slackWebhookUrl,
        (url) => Redacted.value(url).trim() !== "",
      ),
    );
    const problem =
      refusal(given.apiUrl, Option.isSome(given.apiKey)) ??
      (webhook === null ? null : slackRefusal(Redacted.value(webhook).trim()));
    return problem === null
      ? Config.succeed({ ...given, slackWebhookUrl: webhook })
      : Config.fail(new ConfigProvider.SourceError({ message: problem }));
  }),
);

export default class AcmeWorker extends Cloudflare.Worker<AcmeWorker>()(
  "Acme",
  Effect.map(named, (named) => ({
    main: import.meta.url,
    dev: { port: devPort },
    ...named,
  })),
  Effect.gen(function* () {
    const given = yield* settings;
    const db = yield* LedgerResource.bind;
    const env = yield* Cloudflare.Workers.WorkerEnvironment;
    const secret: unknown = env[signingSecretBinding];
    const ownUrl = yield* (yield* Cloudflare.Worker.URL).pipe(
      Effect.provide(RuntimeContext.phantom),
    );

    const { slackWebhookUrl, ...rest } = given;
    const Base = Layer.mergeAll(
      Layer.succeed(Settings, {
        ...rest,
        apiKey: Option.getOrNull(given.apiKey),
        signingSecret: Redacted.make(typeof secret === "string" ? secret : ""),
        origin: typeof ownUrl === "string" ? ownUrl.replace(/\/+$/, "") : "",
      }),
      Layer.succeed(LedgerDatabase, db),
      FetchHttpClient.layer,
      Digest.layerWebCrypto,
      Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)),
    );
    const Live = Target.layer.pipe(
      // Shared by the runs and the receivers of this isolate.
      Layer.provideMerge(DestinationSecrets.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          LedgerD1.layer,
          ToldD1.layer,
          // Every call to the service heard, for the telling.
          Heard.listening.pipe(Layer.provide(ServiceHttp.layer)),
          SlackHttp.layer(
            slackWebhookUrl === null
              ? null
              : Redacted.make(Redacted.value(slackWebhookUrl).trim()),
          ),
        ),
      ),
      Layer.provideMerge(Base),
    );
    const services = yield* Layer.buildWithScope(Live, yield* Scope.make());

    yield* Cloudflare.Workers.cron("* * * * *", () =>
      DateTime.now.pipe(
        Effect.flatMap(Tick.run),
        Effect.tap((result) => Effect.logInfo("tick", result)),
        Effect.tapCause((cause) => Effect.logError("tick failed", cause)),
        Effect.provideContext(services),
      ),
    );

    return {
      fetch: Layer.mergeAll(CanaryHandlers.layer, Hooks.layer).pipe(
        HttpRouter.provideRequest(Layer.succeedContext(services)),
        Layer.provide(Layer.succeedContext(services)),
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(
    Effect.provide(Cloudflare.D1.QueryDatabaseBinding),
    Effect.provide(Cloudflare.Workers.CronEventSourceLive),
  ),
) {}
