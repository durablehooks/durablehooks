/**
 * The web Worker: one origin for everything a person opens in a browser.
 *
 * - The public site, `/` and `/pricing`, with the stylesheet, sprite and
 *   script they load. The pages are static HTML, rendered once when the
 *   module loads; what each request gets is decided in `Site.ts`.
 * - The dashboard, a single-page app under `/app`. Its files are static
 *   assets, built from `apps/dashboard` and served before this Worker runs;
 *   every other address under `/app` gets the app's one document
 *   (`AppShell.ts`).
 * - The management API and sign-in, `/v1` and `/api/auth`, passed on to the
 *   API Worker over a service binding (`Forwarded.ts`). The dashboard calls
 *   them on this origin, so its session cookie is this origin's own.
 *
 * This file only turns those answers into responses.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { ApiWorker } from "@durablehooks/api-worker/ApiWorker";
import { Config, Effect, Option } from "effect";
import {
  Headers,
  HttpClientRequest,
  HttpMethod,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as AppShell from "./AppShell.ts";
import { isForwarded } from "./Forwarded.ts";
import * as Links from "./Links.ts";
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
 * Where the ingest Worker is served, for the dashboard to show. In order:
 * `DURABLEHOOKS_INGEST_URL` when it is set, `in.` under the stack's domain
 * when it has one, and the local ingest port when sign-in is off, which is
 * only ever a stack on someone's own machine. Otherwise it is not known,
 * as for a deploy to `workers.dev` addresses that sets none of these.
 */
const ingestOrigin = Config.all({
  stated: Config.String("DURABLEHOOKS_INGEST_URL").pipe(Config.option),
  apex,
  signIn: Config.Boolean("DURABLEHOOKS_AUTH").pipe(Config.withDefault(true)),
  devIngestPort: Config.Number("DURABLEHOOKS_DEV_INGEST_PORT").pipe(
    Config.withDefault(4400),
  ),
}).pipe(
  Config.map(({ stated, apex, signIn, devIngestPort }) =>
    Option.getOrNull(
      stated.pipe(
        Option.orElse(() => Option.map(apex, (name) => `https://in.${name}`)),
        Option.orElse(() =>
          signIn
            ? Option.none()
            : Option.some(`http://localhost:${devIngestPort}`),
        ),
      ),
    ),
  ),
);

const site = Site.make(Links.defaults);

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

export default class WebWorker extends Cloudflare.Worker<WebWorker>()(
  "Web",
  {
    main: import.meta.url,
    dev: { port: devPort },
    domain,
    // The dashboard's files, from the workspace root. `alchemy.run.ts`
    // builds them before the stack is planned. A path that names no file
    // falls through to `fetch` below.
    assets: { directory: "apps/dashboard/dist" },
  },
  Effect.gen(function* () {
    const api = yield* Cloudflare.Workers.Fetch(ApiWorker);
    const shell = AppShell.make({ ingestOrigin: yield* ingestOrigin });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://web");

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
            site.respond({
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
            HttpServerResponse.empty({
              status: 503,
              headers: { "retry-after": "1", "cache-control": "no-store" },
            }),
          ),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.FetchBinding)),
) {}
