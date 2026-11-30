/**
 * The browser's entry point for the control plane: mounts its app on the
 * document the admin Worker serves at every address of its origin.
 *
 * It provides what only a browser has, and nothing of the app's own: the
 * address bar and `fetch`. Every screen provides the queries and commands
 * it uses itself.
 *
 * Unlike the dashboard's entry, it carries no devtools: the admin
 * document's content security policy is never loosened for them.
 */
import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { DateTime, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { App } from "./App.ts";
import { AdminRoute } from "./routes.ts";

const root = document.getElementById("app");
if (root === null) {
  throw new Error("The control plane's document has no element to mount in.");
}

const Main = Layer.unwrap(
  Effect.gen(function* () {
    const { route } = yield* Router.props(AdminRoute);
    return BrowserHost.mount(
      App,
      { route, startedAt: yield* DateTime.now },
      root,
    );
  }),
).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AdminRoute })),
  Layer.provide(FetchHttpClient.layer),
);

Layer.launch(Main).pipe(Effect.runFork);
