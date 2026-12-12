/**
 * The `Slack` port over a Slack app's Web API: a message is posted with
 * `chat.postMessage` and edited with `chat.update`, as JSON with the app's
 * bot token (`SlackSettings.ts`), and Slack's answer is sorted into what
 * becomes of the notice.
 *
 * Slack answers most refusals with a 200 and `{ ok: false, error }`, so
 * the status alone does not say how a call went; the answer is decoded
 * with a Schema, never read by hand.
 *
 * - **2xx and `ok: true`**: done. A post is answered with where the message
 *   is (`channel`, `ts`), which is what `post` returns; an answer without
 *   them is `SlackUnavailable`, as one that cannot be read is.
 * - **2xx and `ok: false`**: `SlackUnavailable` when the code says Slack is
 *   limiting or failing (`transientCodes`), so the queue tries again;
 *   any other code (`invalid_auth`, `not_in_channel`, `channel_not_found`,
 *   `is_archived`...) is `SlackRejected`, logged and dropped by the
 *   notifier, since Slack will answer the same however often it is asked.
 * - **429, or 5xx**: `SlackUnavailable`, with the `Retry-After` Slack
 *   asked for, so the next try waits at least that long.
 * - **Any other status**: `SlackRejected`.
 * - **No answer, none within `timeout`, or one that is not Slack's
 *   JSON**: `SlackUnavailable`.
 *
 * The token is the app's credential, so it is in no span, log or error: it
 * goes in the `Authorization` header, never the address or the body; the
 * HTTP client's own span, which would record the request, is turned off
 * for these requests; the request carries no trace context (Slack is not
 * part of our traces); and a failure of the client is replaced by what it
 * means, without the request it carried. What Slack said is kept only as
 * its status and its error code (or, when it gave none, the first
 * `reasonLength` characters of its answer).
 *
 * The same caller (`makeCall`) reads the app's workspace for the control
 * plane (`SlackWorkspaceApi.ts`), with the same rules.
 *
 * With no settings (`None`), nothing is posted: each message is logged at
 * debug level, `post` succeeds with `None`, and `update` does nothing, so
 * the notifier acknowledges each notice. That is the case under
 * `alchemy dev`, in the tests that do not stand in for Slack, and on a
 * deployment without the token.
 */
import {
  type PostOptions,
  Slack,
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import type {
  Block,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
import { Duration, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { Settings } from "./SlackSettings.ts";

/** How long Slack has to answer one call, its answer read included. */
export const timeout = Duration.seconds(10);

/** How much of an answer that is not Slack's JSON is kept. */
export const reasonLength = 100;

/** The most Slack takes in one block's text. */
const maxBlockText = 3000;

/**
 * The codes of an `ok: false` answer that say Slack could not take it now,
 * rather than that it never will (docs.slack.dev, each method's Errors).
 */
export const transientCodes: ReadonlySet<string> = new Set([
  // The request was throttled; `Retry-After` says for how long.
  "ratelimited",
  // The app, or the workspace's members, have posted too many messages.
  "rate_limited",
  "message_limit_exceeded",
  // Slack failing; part of it may have been done, as with a timeout.
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "update_failed",
  // The request's body did not arrive whole.
  "request_timeout",
  // The workspace or channel is moving, and is back once it has.
  "team_added_to_org",
  "external_channel_migrating",
]);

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
 * A message as Slack's `chat.postMessage` and `chat.update` take it,
 * without where it goes. The top-level `text`, which notifications and
 * screen readers read, is parsed for mentions only when a call asks with
 * `link_names`, which this never does, so a plain `@here` a person typed
 * there is only text; and `parse: "none"` stops Slack making a bare
 * address there a link. Its `mrkdwn` is still read, so a link the wording
 * wrote as `<url|label>` is still one. `chat.update` must be told
 * `parse: "none"` again: left out, it goes back to Slack's default.
 */
export const payloadOf = (message: SlackMessage) => ({
  text: message.text,
  blocks: message.blocks.map(blockJson),
  parse: "none",
});

/**
 * The body of a post: the message, where it goes, and no link unfurled
 * into a preview (a message with blocks needs both switches off). A reply
 * goes to its thread's channel, under the thread's first message.
 */
export const postBody = (
  channelId: string,
  message: SlackMessage,
  options: PostOptions = {},
) => ({
  channel: options.thread?.channel ?? channelId,
  ...payloadOf(message),
  unfurl_links: false,
  unfurl_media: false,
  ...(options.thread === undefined
    ? {}
    : {
        thread_ts: options.thread.ts,
        reply_broadcast: options.broadcast ?? false,
      }),
});

/**
 * The body of an edit: the message it now says, in place of the one at
 * `ref`. `chat.update` documents no unfurling switches: a message keeps
 * what it was posted with.
 */
export const updateBody = (ref: SlackRef, message: SlackMessage) => ({
  channel: ref.channel,
  ts: ref.ts,
  ...payloadOf(message),
});

/** Slack's answer to any call: JSON, whatever else is in it. */
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** Whether an answer says it went: `ok`, and Slack's code when it did not. */
const Answer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true) }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
]);
const decodeAnswer = Schema.decodeUnknownOption(Answer);

/** Where a posted message is, from a successful answer. */
const decodeRef = Schema.decodeUnknownOption(SlackRef);

/** Seconds from a `Retry-After` header, when it is a whole number of them. */
const RetryAfter = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const decodeRetryAfter = Schema.decodeUnknownOption(RetryAfter);
const retryAfterOf = (header: string | undefined): number | null =>
  Option.getOrNull(
    Option.flatMap(Option.fromUndefinedOr(header), (text) =>
      decodeRetryAfter(text.trim()),
    ),
  );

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

/** What a call sends: JSON, as the methods that write take it, or a form. */
export type CallBody =
  | { readonly json: unknown }
  | { readonly form: Readonly<Record<string, string>> };

/**
 * Calls one of Slack's methods with this token and answers what an
 * `ok: true` answer held (its JSON, for the caller to decode), or how the
 * call failed, as this file's comment says.
 */
export const makeCall =
  (settings: Settings, client: HttpClient.HttpClient) =>
  (
    method: string,
    body: CallBody,
  ): Effect.Effect<unknown, SlackUnavailable | SlackRejected> =>
    Effect.gen(function* () {
      const base = HttpClientRequest.post(
        new URL(method, settings.apiUrl).href,
      ).pipe(HttpClientRequest.bearerToken(settings.token));
      const request =
        "json" in body
          ? HttpClientRequest.bodyText(
              base,
              JSON.stringify(body.json),
              "application/json; charset=utf-8",
            )
          : HttpClientRequest.bodyUrlParams(base, body.form);
      const response = yield* client
        .execute(request)
        .pipe(Effect.mapError(() => noAnswer));
      const { status } = response;
      const retryAfterSeconds = retryAfterOf(response.headers["retry-after"]);
      // An answer whose body cannot be read is sorted by its status, and
      // a 2xx one is then not Slack's JSON.
      const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      const json = decodeJson(text);
      const answer = Option.flatMap(json, decodeAnswer);
      const code = Option.flatMap(answer, (read) =>
        read.ok ? Option.none() : Option.some(read.error),
      );
      if (status === 429 || status >= 500) {
        return yield* new SlackUnavailable({
          status,
          retryAfterSeconds,
          reason: Option.getOrElse(code, () =>
            status === 429 ? "Slack asked to slow down" : "Slack failed",
          ),
        });
      }
      if (status < 200 || status >= 300) {
        return yield* new SlackRejected({
          status,
          reason: Option.getOrElse(code, () => cut(text.trim(), reasonLength)),
        });
      }
      if (Option.isNone(answer) || Option.isNone(json)) {
        return yield* new SlackUnavailable({
          status,
          retryAfterSeconds,
          reason: "Slack's answer was not its JSON",
        });
      }
      const read = answer.value;
      if (!read.ok) {
        return yield* transientCodes.has(read.error)
          ? new SlackUnavailable({
              status,
              retryAfterSeconds,
              reason: read.error,
            })
          : new SlackRejected({ status, reason: read.error });
      }
      return json.value;
    }).pipe(
      // The client's own span would record the request.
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

/** Posts and edits with this token, through the `HttpClient` given. */
const posting = (settings: Settings) =>
  Effect.gen(function* () {
    const call = makeCall(settings, yield* HttpClient.HttpClient);

    const post = Effect.fn("Slack.post")(function* (
      channelId: string,
      message: SlackMessage,
      options?: PostOptions,
    ) {
      yield* Effect.annotateCurrentSpan({
        "durablehooks.slack.channel": channelId,
        "durablehooks.slack.reply": options?.thread !== undefined,
      });
      const answer = yield* call("chat.postMessage", {
        json: postBody(channelId, message, options),
      });
      const ref = decodeRef(answer);
      if (Option.isNone(ref)) {
        return yield* new SlackUnavailable({
          status: 200,
          retryAfterSeconds: null,
          reason: "Slack's answer did not say where the message is",
        });
      }
      return ref;
    });

    const update = Effect.fn("Slack.update")(function* (
      ref: SlackRef,
      message: SlackMessage,
    ) {
      yield* call("chat.update", { json: updateBody(ref, message) });
      return "Updated" as const;
    });

    return Slack.of({ post, update });
  });

/** Posts nothing, and says at debug level what it would have posted. */
const disabled = Slack.of({
  post: (channelId, message) =>
    Effect.logDebug(
      "Slack is not set for this deployment; a notice was not posted",
    ).pipe(
      Effect.annotateLogs({
        "durablehooks.slack.channel": channelId,
        "durablehooks.notice.text": message.text,
      }),
      Effect.as(Option.none()),
    ),
  update: () => Effect.succeed("Skipped" as const),
});

/**
 * `Slack` on the deployment's app, or posting nothing when it has none:
 * the platform's `fetch` in the notifier, a local server in the tests.
 */
export const layer = (
  settings: Option.Option<Settings>,
): Layer.Layer<Slack, never, HttpClient.HttpClient> =>
  Option.match(settings, {
    onNone: () => Layer.succeed(Slack, disabled),
    onSome: (settings) => Layer.effect(Slack, posting(settings)),
  });
