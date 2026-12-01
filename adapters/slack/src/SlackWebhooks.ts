/**
 * The `Slack` port over Slack's incoming webhooks: a message is `POST`ed as
 * JSON to the channel's webhook (`SlackSettings.ts`), and Slack's answer is
 * sorted into what becomes of the notice.
 *
 * - **2xx**: posted.
 * - **429, or 5xx**: `SlackUnavailable`, so the queue tries again; a 429's
 *   `Retry-After` is passed on, so the next try waits at least that long.
 * - **Any other 4xx**: `SlackRejected`, logged and dropped by the notifier.
 *   Slack answers a webhook that was revoked, or whose channel was
 *   archived, with a 403, 404 or 410 and a short code (`no_service`,
 *   `channel_is_archived`), and will answer the same however often it is
 *   asked.
 * - **No answer, or none within `timeout`**: `SlackUnavailable`.
 *
 * A webhook's address is its credential, so it is in no span, log or error:
 * the HTTP client's own span, which would record the address, is turned off
 * for these requests, the request carries no trace context (Slack is not
 * part of our traces), and a failure of the client is replaced by what it
 * means, without the request it carried. What Slack said is kept only as
 * its status and, for a refusal, the first `reasonLength` characters of its
 * answer, which is its own error code.
 *
 * With no settings (`None`), nothing is posted: each message is logged at
 * debug level, and `post` succeeds, so the notifier acknowledges it. That
 * is the case under `alchemy dev`, in the tests that do not stand in for
 * Slack, and on a deployment without the setting.
 */
import {
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import type { Channel } from "@durablehooks/notices/domain/Channel";
import type {
  Block,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { Duration, Effect, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { type Settings, webhookFor } from "./SlackSettings.ts";

/** How long Slack has to answer one post, its answer read included. */
export const timeout = Duration.seconds(10);

/** How much of a refusal's answer is kept. */
export const reasonLength = 100;

/** The most Slack takes in one block's text. */
const maxBlockText = 3000;

const cut = (text: string, length: number) =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`;

/**
 * A text object of `mrkdwn`, `verbatim`: Slack parses nothing in it of
 * its own accord (no bare address made a link, no `@here` or channel name
 * made a mention), and takes only the markup the wording wrote, such as a
 * link to the Log.
 */
const mrkdwn = (text: string) => ({
  type: "mrkdwn",
  text: cut(text, maxBlockText),
  verbatim: true,
});

/** A block in Slack's own JSON. */
const blockJson = (block: Block) => {
  switch (block._tag) {
    case "Section":
      return { type: "section", text: mrkdwn(block.text) };
    case "Context":
      return {
        type: "context",
        elements: block.elements.slice(0, 10).map(mrkdwn),
      };
  }
};

/**
 * A message as Slack's incoming webhooks take it. No link is unfurled
 * into a preview. The top-level `text`, which notifications and screen
 * readers read, is parsed for mentions only when a post asks with
 * `link_names`, which this never does, so a plain `@here` a person typed
 * there is only text; and `parse: "none"` stops Slack making a bare
 * address there a link. Its `mrkdwn` is still read, so a link the wording
 * wrote as `<url|label>` is still one.
 */
export const payloadOf = (message: SlackMessage) => ({
  text: message.text,
  blocks: message.blocks.map(blockJson),
  parse: "none",
  unfurl_links: false,
  unfurl_media: false,
});

/** Seconds from a `Retry-After` header, when it is a number of them. */
const retryAfterOf = (header: string | undefined): number | null => {
  if (header === undefined || !/^\d+$/.test(header.trim())) {
    return null;
  }
  return Number(header.trim());
};

const noAnswer = new SlackUnavailable({
  status: null,
  retryAfterSeconds: null,
  reason: "Slack could not be reached",
});

const timedOut = new SlackUnavailable({
  status: null,
  retryAfterSeconds: null,
  reason: `Slack did not answer within ${Duration.toSeconds(timeout)} seconds`,
});

/** Posts to these webhooks, through the `HttpClient` given. */
const posting = (settings: Settings) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const exchange = (channel: Channel, message: SlackMessage) =>
      Effect.gen(function* () {
        const request = HttpClientRequest.post(
          Redacted.value(webhookFor(settings, channel)),
        ).pipe(HttpClientRequest.bodyJsonUnsafe(payloadOf(message)));
        const response = yield* client
          .execute(request)
          .pipe(Effect.mapError(() => noAnswer));
        const { status } = response;
        if (status >= 200 && status < 300) {
          return;
        }
        if (status === 429 || status >= 500) {
          return yield* new SlackUnavailable({
            status,
            retryAfterSeconds: retryAfterOf(response.headers["retry-after"]),
            reason:
              status === 429 ? "Slack asked to slow down" : "Slack failed",
          });
        }
        const answer = yield* response.text.pipe(
          Effect.orElseSucceed(() => ""),
        );
        return yield* new SlackRejected({
          status,
          reason: cut(answer.trim(), reasonLength),
        });
      });

    const post = Effect.fn("Slack.post")(function* (
      channel: Channel,
      message: SlackMessage,
    ) {
      yield* Effect.annotateCurrentSpan("durablehooks.notice.channel", channel);
      yield* exchange(channel, message).pipe(
        // The client's own span would record the webhook's address.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(timedOut),
        }),
        Effect.tapError((error) =>
          Effect.annotateCurrentSpan({
            "durablehooks.slack.status": error.status ?? 0,
            "durablehooks.slack.reason": error.reason,
          }),
        ),
      );
    });

    return Slack.of({ post });
  });

/** Posts nothing, and says at debug level what it would have posted. */
const disabled = Slack.of({
  post: (channel, message) =>
    Effect.logDebug(
      "Slack is not set for this deployment; a notice was not posted",
    ).pipe(
      Effect.annotateLogs({
        "durablehooks.notice.channel": channel,
        "durablehooks.notice.text": message.text,
      }),
    ),
});

/**
 * `Slack` on the deployment's webhooks, or posting nothing when it has
 * none: the platform's `fetch` in the notifier, a local server in the
 * tests.
 */
export const layer = (
  settings: Option.Option<Settings>,
): Layer.Layer<Slack, never, HttpClient.HttpClient> =>
  Option.match(settings, {
    onNone: () => Layer.succeed(Slack, disabled),
    onSome: (settings) => Layer.effect(Slack, posting(settings)),
  });
