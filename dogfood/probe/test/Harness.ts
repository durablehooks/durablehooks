/** Real routes and migrations against isolated SQLite. Every outbound
 * request goes to the supplied peer, never to the public hosts. */
import { fileURLToPath } from "node:url";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { routes } from "../Routes.ts";
import { read } from "../Settings.ts";
import * as Store from "../Store.ts";

export const make = Effect.fnUntraced(function* (
  vars: Record<string, string>,
  peer: (request: Request) => Promise<Response>,
) {
  const settings = yield* read.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(vars),
    ),
  );
  const db = yield* BunDrizzle.makeWithDefaults();
  yield* migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
  }).pipe(Effect.orDie);
  const app = HttpRouter.toWebHandler(
    routes(settings, Store.make(db)).pipe(
      HttpRouter.provideRequest(
        Layer.succeed(
          FetchHttpClient.Fetch,
          Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) =>
              peer(new Request(input, init)),
            { preconnect: () => {} },
          ),
        ),
      ),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
  return { db, handle: app.handler };
});
export const memory = SqliteClient.layer({ filename: ":memory:" });
