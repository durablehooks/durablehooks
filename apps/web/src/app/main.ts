/**
 * The browser's entry point: mounts the dashboard on the document the web
 * Worker serves under `/app`.
 *
 * It provides what only a browser has, and nothing of the dashboard's own:
 * the address bar and `fetch`. Every screen provides the queries and
 * commands it uses itself.
 */
import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { DateTime, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

/** The path the web Worker serves the dashboard under. */
const base = "/app";

const root = document.getElementById("app");
if (root === null) {
  throw new Error("The dashboard's document has no element to mount in.");
}

const Main = Layer.unwrap(
  Effect.gen(function* () {
    const { route } = yield* Router.props(AppRoute);
    return BrowserHost.mount(
      App,
      { route, startedAt: yield* DateTime.now },
      root,
    );
  }),
).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AppRoute, base })),
  Layer.provide(FetchHttpClient.layer),
);

Layer.launch(Main).pipe(Effect.runFork);
