/**
 * The browser's entry point: mounts the dashboard on the document the web
 * Worker serves under `/app`.
 *
 * It provides what only a browser has, and nothing of the dashboard's own:
 * the address bar, `fetch` and `WebSocket`. Every screen provides the
 * queries, commands and services it uses itself.
 */
import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { DateTime, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Socket from "effect/socket/Socket";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

/** The path the web Worker serves the dashboard under. */
const base = "/app";

const root = document.getElementById("app");
if (root === null) {
  throw new Error("The dashboard's document has no element to mount in.");
}

/**
 * The devtools, in a bundle built with `DURABLEHOOKS_DEVTOOLS` on, and
 * nothing otherwise. `Build.ts` writes the switch into the bundle as a
 * constant, so the minifier drops the branch it rules out, and with it the
 * import of a module nothing else reaches.
 */
const DevTools =
  process.env.DURABLEHOOKS_DEVTOOLS === "true"
    ? Layer.unwrap(
        Effect.promise(() => import("./DevToolsLayer.ts")).pipe(
          Effect.map(({ layer }) => layer),
        ),
      )
    : Layer.empty;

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
  // The environment's watcher opens the browser's own sockets.
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  // The app's message log: the devtools record what every instance does.
  Layer.provide(DevTools),
);

Layer.launch(Main).pipe(Effect.runFork);
