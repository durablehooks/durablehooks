/**
 * The browser's entry point: mounts the dashboard on the document the web
 * Worker serves under `/app`.
 *
 * It provides what only a browser has, and nothing of the dashboard's own:
 * the address bar, `fetch` and `WebSocket`. Every screen provides the
 * queries, commands and services it uses itself. And what a bundle was
 * built with: the devtools, and product analytics (`services/Analytics.ts`),
 * real only in a script built with a PostHog project's token.
 */
import { MessageLog, Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { Context, DateTime, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Socket from "effect/socket/Socket";
import { App } from "./App.ts";
import { Analytics } from "./services/Analytics.ts";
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

/**
 * Product analytics, in a bundle built with a PostHog project's token
 * (`../Analytics.ts`), and none otherwise. The same trick as the
 * devtools': `Build.ts` writes the token in as a constant, empty without
 * one, and the minifier drops the branch with the SDK in it.
 */
const PostHog: Layer.Layer<Analytics> =
  // Compared as written: the minifier folds the constant only here.
  process.env.DURABLEHOOKS_POSTHOG_KEY !== ""
    ? Layer.unwrap(
        Effect.promise(() => import("./PostHogLayer.ts")).pipe(
          Effect.map(({ layer }) =>
            layer(process.env.DURABLEHOOKS_POSTHOG_KEY ?? ""),
          ),
        ),
      )
    : Analytics.none;

/**
 * The app's message log: the devtools record what every instance does,
 * and analytics reads its Command runs and failures. Each sink is given
 * every entry, as `MessageLog.fanout` does, and the other services both
 * provide are kept, `Analytics` among them, which `fanout`'s type would
 * lose.
 */
const Observed = Layer.effectContext(
  Effect.gen(function* () {
    const devtools = yield* Layer.build(DevTools);
    const analytics = yield* Layer.build(PostHog);
    return Context.merge(devtools, analytics).pipe(
      Context.add(
        MessageLog.MessageLog,
        MessageLog.fanoutAll([
          Context.get(devtools, MessageLog.MessageLog),
          Context.get(analytics, MessageLog.MessageLog),
        ]),
      ),
    );
  }),
);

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
  // The message log's sinks, and analytics.
  Layer.provide(Observed),
);

Layer.launch(Main).pipe(Effect.runFork);
