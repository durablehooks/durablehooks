/**
 * An answer that may carry a secret is never kept by a cache: every answer
 * under a secret's path (`/secret`, `/secret/roll`), and under an
 * environment's alerts (`/alerts`, `/alerts/test`), whose webhook address
 * is a secret given there, says `no-store`,
 * whatever it is, the 404 and the 403 included, so nothing has to be known
 * about which ones carry one.
 *
 * The path is read as the router reads it, not as it was sent: the router
 * takes repeated slashes as one, decodes escapes and ignores case, so
 * `/v1//environments/...//SECRET` reaches the same handler, and must be
 * marked the same.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

/** A path as the router matches it: repeated slashes as one, escapes decoded. */
const asRouted = (path: string): string => {
  const single = path.replace(/\/{2,}/g, "/");
  try {
    return decodeURI(single);
  } catch {
    return single;
  }
};

/**
 * A request's path, without its query. Read off the text, as the router
 * does: as a URL, a path that starts `//` would name a host.
 */
const pathOf = (url: string): string =>
  url.startsWith("/") ? (url.split(/[?#]/)[0] ?? url) : new URL(url).pathname;

/** Whether a path is a secret's: the answers under it may carry one. */
export const carriesSecret = (path: string): boolean =>
  /^\/v1\/connections\/oauth\//i.test(asRouted(path)) ||
  /^\/v1\/environments\/[^/]+\/routing\/(providers|authorize)\/?$/i.test(
    asRouted(path),
  ) ||
  /^\/v1\/workspaces\/[^/]+\/billing\//i.test(asRouted(path)) ||
  /^\/v1\/environments\/[^/]+\/(sources|destinations)\/[^/]+\/secret(\/roll)?\/?$/i.test(
    asRouted(path),
  ) ||
  /^\/v1\/environments\/[^/]+\/alerts(\/test)?\/?$/i.test(asRouted(path));

/** Adds `cache-control: no-store` to every answer under a secret's path. */
export const layer = HttpRouter.middleware(
  (app) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Effect.map(app, (response) =>
        carriesSecret(pathOf(request.url))
          ? HttpServerResponse.setHeader(response, "cache-control", "no-store")
          : response,
      ),
    ),
  { global: true },
);
