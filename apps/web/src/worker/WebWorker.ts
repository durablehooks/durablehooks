/**
 * The web Worker: one origin for everything a person opens in a browser.
 *
 * - The public site, `/` and `/pricing`. Its pages are components, rendered
 *   to HTML here, once, the first time one is asked for; what each request
 *   then gets is decided in `Site.ts`. They have no script.
 * - The dashboard, a single-page app under `/app`: every address there
 *   gets the app's one document (`AppShell.ts`).
 * - The files both load, under `/assets/`: the stylesheet they share and
 *   the dashboard's script. They are static assets, built from `src` and
 *   served before this Worker runs.
 * - The management API and sign-in, `/v1` and `/api/auth`, passed on to the
 *   API Worker over a service binding (`Forwarded.ts`). The dashboard calls
 *   them on this origin, so its session cookie is this origin's own.
 *
 * This file only turns those answers into responses.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as Alchemy from "alchemy";
import { Config, Effect, Option } from "effect";
import {
  Headers,
  HttpClientRequest,
  HttpMethod,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as DevTools from "../DevTools.ts";
import * as AppShell from "./AppShell.ts";
import { isForwarded, isUpgrade } from "./Forwarded.ts";
import * as Links from "../site/Links.ts";
import * as Security from "./Security.ts";
import * as Site from "./Site.ts";

/**
 * The port this Worker is served on locally: 4402, unless
 * `DURABLEHOOKS_DEV_WEB_PORT` says otherwise.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_WEB_PORT").pipe(
  Config.withDefault(4402),
);

/** The domain the stack is served under, when it has one. */
const apex = Config.String("DURABLEHOOKS_DOMAIN").pipe(Config.option);

/**
 * The custom domain this Worker is served on: the domain
 * `DURABLEHOOKS_DOMAIN` names itself, with `www.` redirecting to it. Unset,
 * as it is locally, in the tests and until the domain's zone is in the
 * account being deployed to, the Worker has only its `workers.dev` address
 * and Alchemy leaves custom domains alone.
 */
const domain = apex.pipe(
  Config.map(
    Option.match({
      onNone: () => undefined,
      onSome: (name) => ({ name, redirects: [`www.${name}`] }),
    }),
  ),
);

/**
 * The name this Worker is deployed under. On `prod` it is `www`, so its
 * `workers.dev` address is `www.<account>.workers.dev`, short enough to
 * type and show until there is a domain. On every other stage Alchemy
 * derives one from the stack, the stage and the Worker, so stages in one
 * account never collide. A Worker's props cannot ask for the stage, but
 * Alchemy evaluates them where the stack provides it, so it is read as an
 * optional service. Changing the name replaces the Worker.
 */
const named = Effect.serviceOption(Alchemy.Stage).pipe(
  Effect.map((stage) =>
    Option.contains(stage, "prod") ? { name: "www" } : {},
  ),
);

/** A reply from `Site` or `AppShell` as an HTTP response. */
export const toResponse = (
  reply: Site.Reply,
): HttpServerResponse.HttpServerResponse =>
  reply.body === null
    ? HttpServerResponse.empty({ status: reply.status, headers: reply.headers })
    : HttpServerResponse.text(reply.body, {
        status: reply.status,
        headers: reply.headers,
        ...(reply.headers["content-type"] === undefined
          ? {}
          : { contentType: reply.headers["content-type"] }),
      });

/**
 * The answer when a request could not be passed on to the API Worker. It
 * carries `Retry-After`, as the API's and ingest's own 503s do: `dh` asks
 * again only when it is told how long to wait.
 */
export const unavailable: Site.Reply = {
  status: 503,
  headers: {
    ...Security.base,
    "retry-after": "1",
    "cache-control": "no-store",
  },
  body: null,
};

/**
 * The answer to a WebSocket upgrade on a path this origin passes on: the
 * relay is the API Worker's, at its own address (`Forwarded.ts`).
 */
export const upgradeRefused: Site.Reply = {
  status: 400,
  headers: {
    ...Security.base,
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  },
  body: "A WebSocket is not passed on from this address. Give dh the API's own address (api.<domain>), not the dashboard's.",
};

export default class WebWorker extends Cloudflare.Worker<WebWorker>()(
  "Web",
  Effect.map(named, (named) => ({
    main: import.meta.url,
    dev: { port: devPort },
    ...named,
    domain,
    // The built stylesheet and script, from the workspace root.
    // `alchemy.run.ts` builds them before the stack is planned. A path
    // that names no file falls through to `fetch` below.
    assets: { directory: "apps/web/dist" },
    // Alchemy marks every top-level call in `@effect/*` as free of side
    // effects, so that what a Worker does not use of Effect is left out of
    // its bundle. Effect UI says how a document's head is put together
    // with one such call, when its module loads. With that call gone a
    // page renders with no title, no description and no language, and
    // nothing fails. So this Worker's list leaves `@effect/*` out.
    build: {
      pure: {
        replaceDefaults: true,
        packages: ["effect", "alchemy", "@alchemy.run/*", "@distilled.cloud/*"],
      },
    },
  })),
  Effect.gen(function* () {
    const api = yield* Cloudflare.Workers.Fetch(ApiWorker);
    const shell = AppShell.make({
      // Matches the bundle `alchemy.run.ts` built with the same switch.
      devtools: yield* DevTools.enabled,
    });
    // Rendered by the first request that needs a page, and kept for as
    // long as this isolate lives. Not rendered here, where the Worker is
    // only being set up: a render is work, and belongs to a request.
    const site = yield* Effect.cached(Site.render(Links.defaults));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://web");

        if (isForwarded(url.pathname) && isUpgrade(request.headers)) {
          return toResponse(upgradeRefused);
        }
        if (
          isForwarded(url.pathname) &&
          HttpMethod.isHttpMethod(request.method)
        ) {
          // Sent under this origin's own address, which a service binding
          // ignores for routing. Sign-in compares the address with the
          // `Origin` header, and sets its cookies for the host it sees.
          const address = Option.getOrElse(
            HttpServerRequest.toURL(request),
            () => url,
          );
          const upstream = HttpClientRequest.make(request.method)(
            address.toString(),
          ).pipe(HttpClientRequest.setHeaders(request.headers));
          const response = yield* api(
            HttpMethod.hasBody(request.method)
              ? HttpClientRequest.bodyUint8Array(
                  upstream,
                  new Uint8Array(yield* request.arrayBuffer),
                  request.headers["content-type"] ?? "application/octet-stream",
                )
              : upstream,
          );
          // Cookies are carried apart from the other headers, so that two
          // `Set-Cookie` headers are not joined into one.
          return HttpServerResponse.stream(response.stream, {
            status: response.status,
            headers: Headers.remove(response.headers, "set-cookie"),
            cookies: response.cookies,
          });
        }

        return toResponse(
          shell.respond({ method: request.method, path: url.pathname }) ??
            (yield* site).respond({
              method: request.method,
              path: url.pathname,
              ifNoneMatch: request.headers["if-none-match"],
            }),
        );
      }).pipe(
        // The API Worker could not be reached, or the request could not be
        // read: either may pass, so the caller is told to try again.
        Effect.catch((error) =>
          Effect.as(
            Effect.logError("a request could not be passed to the API", error),
            toResponse(unavailable),
          ),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.FetchBinding)),
) {}
