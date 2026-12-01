/**
 * `Slack` over an incoming webhook: a message is `POST`ed as JSON,
 * `{ "text": ... }`, to `ACME_SLACK_WEBHOOK_URL`, and Slack's answer is
 * sorted into what becomes of it.
 *
 * - **2xx**: posted.
 * - **No answer, none within `timeout`, a 429 or a 5xx**: a `SlackError`
 *   that may be tried again: what it said is told again by a later tick.
 * - **Any other 4xx**: refused for good (a revoked webhook, an archived
 *   channel), and not asked again.
 *
 * A webhook's address is its credential, so it is in no span, log or
 * error: the HTTP client's span is turned off for these requests, no
 * trace context goes with them, and a failure of the client is replaced
 * by what it means, without the request it carried.
 *
 * With no webhook set, nothing is posted: each message is logged at debug
 * level and the post succeeds as `disabled`, so what Acme found is still
 * kept as said, but no post is counted as one Slack took.
 *
 * Slack is not the service, so a post is not paid for from a tick's
 * budget of fetches (`Budget.ts`); but it is one of the Worker's
 * connections, so a tick posts one at a time, each bounded by `timeout`,
 * and at most four a tick (`Telling.ts`).
 */
import { Duration, Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Slack, SlackError } from "../application/Slack.ts";
import type { SlackText } from "../domain/Notice.ts";

/** How long Slack has to answer one post. */
export const timeout = Duration.seconds(5);

/** How much of a refusal's answer is kept: Slack's own error code. */
const reasonLength = 100;

const noAnswer = new SlackError({
  status: null,
  again: true,
  message: "Slack could not be reached",
});

const timedOut = new SlackError({
  status: null,
  again: true,
  message: `Slack did not answer within ${Duration.format(timeout)}`,
});

/** Posts to the webhook, or, with none, posts nothing. */
export const layer = (webhook: Redacted.Redacted<string> | null) =>
  Layer.effect(
    Slack,
    Effect.gen(function* () {
      if (webhook === null) {
        return Slack.of({
          post: (message) =>
            Effect.logDebug(
              "no Slack webhook is set; not posted",
              message,
            ).pipe(Effect.as("disabled" as const)),
        });
      }
      const client = yield* HttpClient.HttpClient;

      const exchange = (message: SlackText) =>
        Effect.gen(function* () {
          const response = yield* client
            .execute(
              HttpClientRequest.post(Redacted.value(webhook)).pipe(
                HttpClientRequest.bodyJsonUnsafe({ text: message.text }),
              ),
            )
            .pipe(Effect.mapError(() => noAnswer));
          const { status } = response;
          if (status >= 200 && status < 300) {
            return "posted" as const;
          }
          if (status === 429 || status >= 500) {
            return yield* new SlackError({
              status,
              again: true,
              message:
                status === 429 ? "Slack asked to slow down" : "Slack failed",
            });
          }
          const answer = yield* response.text.pipe(
            Effect.orElseSucceed(() => ""),
          );
          return yield* new SlackError({
            status,
            again: false,
            message: `Slack refused it: ${answer.trim().slice(0, reasonLength)}`,
          });
        });

      const post = Effect.fn("Slack.post")(function* (message: SlackText) {
        return yield* exchange(message).pipe(
          // The client's own span would record the webhook's address.
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(timedOut),
          }),
        );
      });

      return Slack.of({ post });
    }),
  );
