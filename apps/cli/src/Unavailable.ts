/**
 * `dh` asks again when the API answers 503, a few times, before it gives up
 * and says "Try again".
 *
 * 503 is how the API says nothing is wrong with the request and the service
 * could not answer it just now, such as when the control database stayed
 * busy through its own retries. Asking again shortly after usually works,
 * so a person should not have to. Only a request that is safe to send twice
 * is sent again: by HTTP's rules, any method but POST. A POST is sent again
 * only where the caller says it is safe, such as asking for a new sign-in
 * code (an unused one simply expires).
 */
import { Duration, Effect } from "effect";
import {
  HttpClient,
  type HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

/** How many more times a request answered 503 is sent. */
export const retries = 3;

/** The wait when the answer does not say, and the bounds of one that does. */
const defaultWait = Duration.seconds(1);
const shortestWait = Duration.millis(250);
const longestWait = Duration.seconds(2);

/** How long a 503 asks to wait, from its `Retry-After` in seconds, bounded. */
export const waitFor = (
  response: HttpClientResponse.HttpClientResponse,
): Duration.Duration => {
  const seconds = Number(response.headers["retry-after"]);
  if (!Number.isFinite(seconds)) return defaultWait;
  return Duration.clamp(Duration.seconds(seconds), {
    minimum: shortestWait,
    maximum: longestWait,
  });
};

const repeatableMethods = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

/** Whether HTTP allows a request to be sent twice. */
export const isRepeatable = (
  request: HttpClientRequest.HttpClientRequest,
): boolean => repeatableMethods.has(request.method);

/**
 * Sends a request, and again after a 503, up to `retries` more times. The
 * last answer is returned, 503 or not.
 */
export const whileUnavailable = <E, R>(
  send: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>,
): Effect.Effect<HttpClientResponse.HttpClientResponse, E, R> => {
  const attempt = (
    left: number,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, E, R> =>
    Effect.flatMap(send, (response) =>
      response.status === 503 && left > 0
        ? Effect.sleep(waitFor(response)).pipe(
            Effect.andThen(attempt(left - 1)),
          )
        : Effect.succeed(response),
    );
  return attempt(retries);
};

/** A client that sends a repeatable request again after a 503. */
export const client = <E, R>(
  self: HttpClient.HttpClient.With<E, R>,
): HttpClient.HttpClient.With<E, R> =>
  HttpClient.transform(self, (send, request) =>
    isRepeatable(request) ? whileUnavailable(send) : send,
  );
