/**
 * The web Worker: serves the public site, `/` and `/pricing`, with the
 * stylesheet, sprite and script they load. Later the same Worker serves
 * the dashboard's single-page app under `/app`, so the site, the dashboard
 * and sign-in share one origin.
 *
 * The pages are static HTML, rendered once when the module loads. What
 * each request gets is decided in `Site.ts`; this file only turns that
 * answer into a response.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Links from "./Links.ts";
import * as Site from "./Site.ts";

/**
 * The port this Worker is served on locally: 4402, unless
 * `DURABLEHOOKS_DEV_WEB_PORT` says otherwise.
 */
const devPort = Config.Number("DURABLEHOOKS_DEV_WEB_PORT").pipe(
  Config.withDefault(4402),
);

/**
 * The custom domain this Worker is served on: the domain
 * `DURABLEHOOKS_DOMAIN` names itself, with `www.` redirecting to it. Unset,
 * as it is locally, in the tests and until the domain's zone is in the
 * account being deployed to, the Worker has only its `workers.dev` address
 * and Alchemy leaves custom domains alone.
 */
const domain = Config.String("DURABLEHOOKS_DOMAIN").pipe(
  Config.map((apex) => ({ name: apex, redirects: [`www.${apex}`] })),
  Config.withDefault(undefined),
);

const site = Site.make(Links.defaults);

/** A reply from `Site` as an HTTP response. */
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
  { main: import.meta.url, dev: { port: devPort }, domain },
  Effect.succeed({
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://web");
      return toResponse(
        site.respond({
          method: request.method,
          path: url.pathname,
          ifNoneMatch: request.headers["if-none-match"],
        }),
      );
    }),
  }),
) {}
