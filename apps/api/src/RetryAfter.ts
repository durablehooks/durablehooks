/**
 * Every 503 the API Worker answers says when to try again: those of the
 * management API, of sign-in, of the relay's upgrade and of the `/device`
 * page alike. A 503 means only "ask again" (`Unavailable.ts`), and a
 * client that is told when waits that long instead of guessing.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

/** How long a caller told 503 is asked to wait, in seconds. */
export const retryAfterSeconds = "1";

/** Adds `Retry-After` to a 503 that does not already say. */
export const layer = HttpRouter.middleware(
  (app) =>
    Effect.map(app, (response) =>
      response.status === 503 && response.headers["retry-after"] === undefined
        ? HttpServerResponse.setHeader(
            response,
            "retry-after",
            retryAfterSeconds,
          )
        : response,
    ),
  { global: true },
);
