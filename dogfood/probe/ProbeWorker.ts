/** An isolated public MCP client and its own signed delivery sink. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import { Effect, Layer } from "effect";
import { Etag, HttpPlatform, HttpRouter } from "effect/http";
import { routes } from "./Routes.ts";
import { read } from "./Settings.ts";
import { make } from "./Store.ts";

const db = Cloudflare.D1.Database("ProbeState", {
  migrations: "dogfood/probe/migrations",
  jurisdiction: "eu",
});
export default class ProbeWorker extends Cloudflare.Worker<ProbeWorker>()(
  "McpProbe",
  { name: "durablehooks-mcp-probe", main: import.meta.url },
  Effect.gen(function* () {
    const settings = yield* read;
    const storage = make(
      yield* Drizzle.D1(yield* Cloudflare.D1.QueryDatabase(db)),
    );
    return {
      fetch: routes(settings, storage).pipe(
        Layer.provide([HttpPlatform.layer, Etag.layer]),
        HttpRouter.toHttpEffect,
      ),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
) {}
