/** Run the notification relay on loopback behind an HTTP reverse proxy.
 * Its private SQLite ledger must survive restarts. No live Worker changes. */
import { fileURLToPath } from "node:url";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import {
  Config,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Result,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import * as LedgerD1 from "@durablehooks/slack/LedgerD1";
import { handle } from "./NotificationRelay.ts";
import { read, Settings, standard } from "./Settings.ts";

const signing = (name: string) =>
  Effect.gen(function* () {
    const key = standard.key(yield* Config.Redacted(name), "current");
    if (
      Result.isFailure(key) ||
      Redacted.value(key.success.bytes).length !== 32
    )
      return yield* Effect.die("Invalid destination signing key");
    return key.success;
  });
const { settings, slack, config, port } = await Effect.runPromise(
  Effect.gen(function* () {
    const destination = yield* read;
    const api = new URL(yield* Config.String("DURABLEHOOKS_API_URL"));
    const local =
      api.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(api.hostname);
    if (!local && api.protocol !== "https:")
      return yield* Effect.die("Expected HTTPS or a local API");
    if (local && destination.slack.apiUrl.protocol !== "http:")
      return yield* Effect.die(
        "Local publishing requires a loopback Slack fixture",
      );
    const token = local
      ? Redacted.make("local")
      : yield* Config.Redacted("DURABLEHOOKS_API_KEY");
    const github = yield* signing("GITHUB_DESTINATION_SECRET");
    const polar = yield* signing("POLAR_DESTINATION_SECRET");
    if (
      new Set(
        [github, polar, destination.settings.key].map((k) =>
          Buffer.from(Redacted.value(k.bytes)).toString("base64"),
        ),
      ).size !== 3
    )
      return yield* Effect.die("Use three separate destination secrets");
    return {
      ...destination,
      config: { api, token, github, polar },
      port: yield* Config.Number("DOGFOOD_DEV_PORT"),
    };
  }),
);
const ledger = Layer.unwrap(
  Effect.gen(function* () {
    const db = yield* BunDrizzle.makeWithDefaults();
    yield* migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL("../migrations", import.meta.url),
      ),
    }).pipe(Effect.orDie);
    return LedgerD1.layer(db);
  }),
).pipe(Layer.provide(SqliteClient.layer({ filename: "notifications.sqlite" })));
const runtime = ManagedRuntime.make(
  Layer.mergeAll(
    ledger,
    Layer.succeed(Settings, settings),
    SlackApi.layer(Option.some(slack)).pipe(
      Layer.provide(FetchHttpClient.layer),
    ),
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)),
  ),
);
await runtime.context();
Bun.serve({
  hostname: "127.0.0.1",
  port,
  maxRequestBodySize: 5 * 1024 * 1024,
  fetch: (request) =>
    runtime
      .runPromise(handle(request, config))
      .catch(() => new Response(null, { status: 503 })),
});
console.log("Notification relay ready");
