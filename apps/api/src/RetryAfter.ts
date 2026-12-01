/**
 * Every 503 the API Worker answers says when to try again: those of the
 * management API, of sign-in, of the relay's upgrade and of the `/device`
 * page alike. A 503 means only "ask again" (`Unavailable.ts`), and a
 * client that is told when waits that long instead of guessing.
 *
 * So does a 429, the sign-in system's answer to a client over one of its
 * limits (`Auth.ts`). Better Auth says when in a header of its own,
 * `X-Retry-After`; the standard `Retry-After` is given the same value.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

/** How long a caller told 503 is asked to wait, in seconds. */
export const retryAfterSeconds = "1";

/** When a response says to try again, if it should say and does not yet. */
const toSay = (
  response: HttpServerResponse.HttpServerResponse,
): string | undefined => {
  if (response.headers["retry-after"] !== undefined) {
    return undefined;
  }
  if (response.status === 503) {
    return retryAfterSeconds;
  }
  if (response.status === 429) {
    return response.headers["x-retry-after"];
  }
  return undefined;
};

/** Adds `Retry-After` to a 503 or a 429 that does not already say. */
export const layer = HttpRouter.middleware(
  (app) =>
    Effect.map(app, (response) => {
      const after = toSay(response);
      return after === undefined
        ? response
        : HttpServerResponse.setHeader(response, "retry-after", after);
    }),
  { global: true },
);
