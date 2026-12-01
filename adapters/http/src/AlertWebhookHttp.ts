/**
 * The alerts context's `WebhookPoster` over HTTP: posts an alert's JSON
 * to the webhook a tenant set, and says what came of it.
 *
 * - **The address is a secret** (a Slack incoming webhook's is its
 *   credential), so nothing here records it: the HTTP client's own span,
 *   which would, and trace propagation are off for the request, as the
 *   Slack adapter has them, and no span, log or error carries it. A
 *   failure says the status, or that there was no answer, and no more.
 * - **A short timeout** (`timeout`): a webhook is a chat's or a pager's,
 *   which answer at once or not at all.
 * - **No redirect is followed**: its target is not one anyone checked
 *   (the dispatcher's rule), so a redirect is a refusal.
 *
 * A 2xx is posted. A 429, a 5xx, a timeout or no answer is `NotSentNow`,
 * tried again by the alerter; anything else (a 4xx, a redirect) is
 * `Refused`, since asking again would be answered the same.
 */
import {
  NotSentNow,
  Refused,
} from "@durablehooks/alerts/application/SendFailures";
import { WebhookPoster } from "@durablehooks/alerts/application/WebhookPoster";
import type { WebhookBody } from "@durablehooks/alerts/domain/Wording";
import { Duration, Effect, Layer, Option, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

/** How long a webhook has to answer. */
export const timeout = Duration.seconds(10);

/** `WebhookPoster` on the `HttpClient` given. */
export const layer = Layer.effect(
  WebhookPoster,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const post = Effect.fn("WebhookPoster.post")(function* (
      url: Redacted.Redacted<string>,
      body: WebhookBody,
    ) {
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
      const request = HttpClientRequest.bodyText(
        HttpClientRequest.post(Redacted.value(url)),
        JSON.stringify(body),
        "application/json; charset=utf-8",
      );
      const answered = yield* client.execute(request).pipe(
        Effect.flatMap((response) =>
          // The answer's body is not read: what it says is the status.
          Effect.as(response.text.pipe(Effect.ignore), response.status),
        ),
        Effect.scoped,
        Effect.timeoutOption(timeout),
        Effect.provideService(FetchHttpClient.RequestInit, {
          ...Option.getOrElse(init, () => ({})),
          redirect: "manual",
        }),
        // The client's own span would record the address.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(
          () => new NotSentNow({ reason: "the webhook could not be reached" }),
        ),
      );
      if (Option.isNone(answered)) {
        return yield* new NotSentNow({
          reason: `the webhook did not answer within ${Duration.toSeconds(timeout)} seconds`,
        });
      }
      const status = answered.value;
      yield* Effect.annotateCurrentSpan("http.response.status_code", status);
      if (status >= 200 && status < 300) {
        return;
      }
      if (status === 429 || status >= 500) {
        return yield* new NotSentNow({
          reason: `the webhook answered ${status}`,
        });
      }
      return yield* new Refused({ reason: `the webhook answered ${status}` });
    });

    return WebhookPoster.of({ post });
  }),
);
