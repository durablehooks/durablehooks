/** Wire the receiver to its own D1 ledger and a dedicated Slack app.
 * Deliveries reach it over HTTPS, with no binding to the platform. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stage } from "alchemy";
import { Config, Effect, Layer, Option } from "effect";
import { Etag, HttpPlatform, HttpRouter } from "effect/http";
import * as LedgerResource from "./LedgerResource.ts";
import * as Receiver from "./Receiver.ts";
import { read } from "./Settings.ts";

export default class DogfoodWorker extends Cloudflare.Worker<DogfoodWorker>()(
  "GitHubSlack",
  Effect.map(Effect.serviceOption(Stage), (stage) => ({
    ...(Option.contains(stage, "prod")
      ? { name: "durablehooks-github-slack" }
      : {}),
    main: import.meta.url,
    dev: {
      port: Config.Number("DOGFOOD_DEV_PORT").pipe(Config.withDefault(4720)),
    },
  })),
  Effect.gen(function* () {
    const config = yield* read;
    const ledger = yield* LedgerResource.bind;
    return {
      fetch: Receiver.routes(config).pipe(
        HttpRouter.provideRequest(ledger),
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
