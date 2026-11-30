/**
 * An answer that may carry a secret is never kept by a cache: every answer
 * under a secret's path (`/secret`, `/secret/roll`) says `no-store`,
 * whatever it is, the 404 and the 403 included, so nothing has to be known
 * about which ones carry one.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

/** Whether a path is a secret's: the answers under it may carry one. */
export const carriesSecret = (path: string): boolean =>
  /^\/v1\/environments\/[^/]+\/(sources|destinations)\/[^/]+\/secret(\/roll)?\/?$/.test(
    path,
  );

/** Adds `cache-control: no-store` to every answer under a secret's path. */
export const layer = HttpRouter.middleware(
  (app) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Effect.map(app, (response) =>
        carriesSecret(new URL(request.url, "http://api.invalid").pathname)
          ? HttpServerResponse.setHeader(response, "cache-control", "no-store")
          : response,
      ),
    ),
  { global: true },
);
