/**
 * The web Worker: one origin for everything a person opens in a browser.
 *
 * - The public site, `/` and `/pricing`. Its pages are components, rendered
 *   to HTML here, once, the first time one is asked for, with what the
 *   deployment says of billing and sign-up; what each request then gets is
 *   decided in `Site.ts`. The quickstart includes a clipboard helper. Beside them,
 *   for crawlers, `robots.txt` and `sitemap.xml`, whose addresses are on
 *   this Worker's own origin, and the icon, `/favicon.ico`, a static
 *   asset (`Favicon.ts`).
 * - The dashboard, a single-page app under `/app`: every address there
 *   gets the app's one document (`AppShell.ts`).
 * - The files both load, under `/assets/`: the stylesheet they share and
 *   the dashboard's script. They are static assets, built from `src` and
 *   served before this Worker runs.
 * - The management API and sign-in, `/v1` and `/api/auth`, passed on to the
 *   API Worker over a service binding (`Forwarded.ts`). The dashboard calls
 *   them on this origin, so its session cookie is this origin's own. The
 *   relay's WebSocket upgrade, which the dashboard opens to watch an
 *   environment, is passed on there too, as the request the runtime gave
 *   (`passNative`), so the API Worker's 101 and its socket come back whole.
 * - The dashboard's product analytics, under `Analytics.path`, passed on to
 *   PostHog when a project's token is set (`AnalyticsProxy.ts`), and
 *   answered as any unknown path otherwise.
 *
 * This file only turns those answers into responses.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import * as ProductCounts from "@durablehooks/notices-queue/ProductCounts";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import * as Alchemy from "alchemy";
import { Config, Effect, Option } from "effect";
import {
  Headers,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpMethod,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Analytics from "../Analytics.ts";
import * as DevTools from "../DevTools.ts";
import * as AnalyticsProxy from "./AnalyticsProxy.ts";
import * as AppShell from "./AppShell.ts";
import * as Favicon from "./Favicon.ts";
import { isForwarded, isUpgrade } from "./Forwarded.ts";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import * as SignUpOpen from "@durablehooks/tenancy/domain/SignUpOpen";
import * as Links from "../site/Links.ts";
import * as Security from "./Security.ts";
import * as Inbox from "./Inbox.ts";
import * as Status from "./Status.ts";
import { ingestOrigin } from "@durablehooks/api-worker/IngestOrigin";
import * as Site from "./Site.ts";

/**
 * The port this Worker is served on locally: 4402, unless
 * `DURABLEHOOKS_DEV_WEB_PORT` says otherwise.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_WEB_PORT").pipe(
  Config.withDefault(4402),
);

/**
 * Whether the site's header offers to sign up: the API Worker's own
 * setting (`SignUpOpen`), read here too so Alchemy binds it to this
 * Worker, and off with sign-in off, where there are no accounts. The API
 * Worker stops the deploy when it is open without mail, so a page never
 * offers what the API would refuse.
 */
const signUpOpen = Config.all({
  open: SignUpOpen.config,
  signIn: Config.Boolean("DURABLEHOOKS_AUTH").pipe(Config.withDefault(true)),
}).pipe(Config.map(({ open, signIn }) => open && signIn));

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

/** The runtime's own service binding, as Alchemy adapts it. */
type RawBinding = Parameters<typeof Cloudflare.fromCloudflareFetcher>[0];

export default class WebWorker extends Cloudflare.Worker<WebWorker>()(
  "Web",
  Effect.map(Effect.all([named, ErrorTail.props]), ([named, tail]) => ({
    main: import.meta.url,
    // Its traces go to the notifier, which tells of the errors in them.
    ...tail,
    dev: { port: devPort },
    ...named,
    domain,
    // The built stylesheet and script, from the workspace root.
    // `alchemy.run.ts` builds them before the stack is planned. A path
    // that names no file falls through to `fetch` below. The icon at the
    // directory's root is cached for long (`Favicon.ts`).
    assets: { directory: "apps/web/dist", headers: Favicon.headersRule },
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
    // The same service binding, unwrapped, for upgrades and OAuth redirects. `Fetch` above
    // registered it under the API Worker's logical id, and gives only an
    // HTTP client, which would turn the 101 into an ordinary response and
    // lose its socket. Read per request: the environment is filled in only
    // once a request runs.
    const env = yield* Cloudflare.Workers.WorkerEnvironment;
    const passNative = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.suspend(() =>
        Cloudflare.fromCloudflareFetcher(
          (env as Record<string, unknown>)[ApiWorker.LogicalId] as RawBinding,
        ).fetch(request),
      );
    // PostHog's ingest host, when a project's token is set: both read
    // here, where the Worker is set up, so the deploy binds them.
    const count = yield* ProductCounts.bind;
    const analyticsKey = yield* Analytics.key;
    const analytics = Option.as(analyticsKey, yield* Analytics.host);
    const devtools = yield* DevTools.enabled;
    // Only the public sign-in options, through a fresh request on the
    // binding. Never forward a visitor's headers, path or search here.
    const publicApi = HttpClient.makeWith<
      never,
      never,
      HttpClientError.HttpClientError,
      never
    >(
      (request) =>
        request.pipe(
          Effect.flatMap(api),
          Effect.mapError(
            (reason) => new HttpClientError.HttpClientError({ reason }),
          ),
          Effect.provide(Alchemy.RuntimeContext.phantom),
        ),
      (request) =>
        Effect.succeed(
          HttpClientRequest.prependUrl(request, "https://api.internal"),
        ),
    );
    const fallback = AppShell.make({ devtools });
    const dashboard = yield* AppShell.cached(
      AppShell.render.pipe(
        Effect.provideService(HttpClient.HttpClient, publicApi),
        Effect.map((html) => AppShell.make({ devtools, html })),
      ),
      fallback,
    );
    // This Worker's own address, which Alchemy binds into it, as the API
    // Worker reads its own: the sitemap's addresses are whole. While the
    // stack is planned there is none.
    const bound = yield* (yield* Cloudflare.Worker.URL).pipe(
      Effect.provide(Alchemy.RuntimeContext.phantom),
    );
    const origin =
      typeof bound === "string" && bound !== ""
        ? Option.some(bound.replace(/\/+$/, ""))
        : Option.none<string>();
    // Rendered by the first request that needs a page, and kept for as
    // long as this isolate lives. Not rendered here, where the Worker is
    // only being set up: a render is work, and belongs to a request.
    const settings = {
      analytics: Option.isSome(analytics),
      billing: yield* BillingSettings.enabled,
      signUpOpen: yield* signUpOpen,
    };
    const ingest = yield* ingestOrigin;
    const site = yield* Effect.cached(
      Site.render(Links.defaults, origin, settings),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        // The ownership file needs the incoming origin, which request.url omits.
        const url = new URL(request.originalUrl, "http://web");
        const documentResponse = Effect.fnUntraced(function* (
          response: HttpServerResponse.HttpServerResponse,
        ) {
          if (
            request.method === "GET" &&
            response.status === 200 &&
            url.pathname !== "/tools" &&
            !url.pathname.startsWith("/tools/") &&
            response.headers["content-type"]?.startsWith("text/html") &&
            request.cookies["dh-no-count"] !== "1" &&
            request.headers["sec-gpc"] !== "1"
          )
            yield* count("page requests");
          return response;
        });
        if (
          url.pathname === "/inbox" ||
          url.pathname === "/inbox/claim" ||
          url.pathname === "/inbox/pair" ||
          url.pathname === Inbox.sandboxPath ||
          url.pathname === Inbox.runPath
        )
          return yield* Inbox.respond(
            request,
            publicApi,
            settings.signUpOpen,
            settings.analytics,
          ).pipe(Effect.flatMap(documentResponse));

        if (
          Option.isSome(analytics) &&
          AnalyticsProxy.isProxied(url.pathname)
        ) {
          return toResponse(
            yield* AnalyticsProxy.pass(analytics.value, {
              method: request.method,
              path: url.pathname,
              search: url.search,
              headers: request.headers,
              body: request.stream,
            }),
          );
        }
        // Preserve the edge request's manual redirect mode. Rebuilding a
        // request follows provider redirects inside the service binding.
        const approval =
          url.pathname.startsWith("/v1/connections/oauth/") ||
          ["/mcp/authorize", "/mcp/review", "/mcp/apps"].includes(url.pathname);
        // Keep discovery, consent and redirects on the configured dashboard
        // origin. Never send OAuth requests through analytics or site rendering.
        const mcp =
          url.pathname === "/mcp" ||
          url.pathname.startsWith("/mcp/") ||
          [
            "/.well-known/oauth-protected-resource",
            "/.well-known/oauth-protected-resource/mcp",
            "/.well-known/oauth-authorization-server",
          ].includes(url.pathname);
        if (
          (isForwarded(url.pathname) && isUpgrade(request.headers)) ||
          approval ||
          mcp
        ) {
          // As the runtime gave it: this origin's own address, which a
          // service binding ignores for routing, and the browser's
          // `Origin` and cookie, which the API Worker checks.
          const response = yield* passNative(request);
          // A link from dh or MCP can land in a signed-out browser. Keep
          // the ticket here, out of the login URL and dashboard analytics.
          if (
            approval &&
            response.status === 401 &&
            request.headers.accept?.includes("text/html")
          ) {
            return HttpServerResponse.text(
              `<!doctype html><meta name="viewport" content="width=device-width"><title>Sign in · Durablehooks</title>
              <main style="font:1rem/1.6 system-ui;max-width:28rem;margin:12vh auto;padding:1.5rem">
              <h1>Sign in to continue</h1>
              <p><a href="/app/sign-in" target="_blank" rel="noreferrer">Sign in to Durablehooks</a> in a new tab. Then return here to continue.</p>
              <a href="">Continue</a></main>`,
              {
                status: 401,
                contentType: "text/html; charset=utf-8",
                headers: {
                  ...Security.forDocument(
                    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
                  ),
                  "referrer-policy": "no-referrer",
                  "cache-control": "no-store",
                },
              },
            );
          }
          return response;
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

        const shell =
          request.method === "GET" && AppShell.matches(url.pathname)
            ? yield* dashboard
            : fallback;
        const app = shell.respond({
          method: request.method,
          path: url.pathname,
        });
        if (app !== null) {
          return yield* documentResponse(toResponse(app));
        }
        if (
          (url.pathname === "/status" || url.pathname === "/status/") &&
          (request.method === "GET" || request.method === "HEAD")
        ) {
          const page = (yield* site).respond({
            method: request.method,
            path: "/status",
          });
          return yield* documentResponse(
            toResponse(yield* Status.check(page, publicApi, ingest)),
          );
        }
        return yield* documentResponse(
          toResponse(
            (yield* site).respond({
              method: request.method,
              path: url.pathname,
              origin: url.origin,
              ifNoneMatch: request.headers["if-none-match"],
            }),
          ),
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
  }).pipe(
    Effect.provide(Cloudflare.Workers.FetchBinding),
    Effect.provide(Cloudflare.Queues.WriteQueueBinding),
  ),
) {}
