/** Verify both hops before processing a notification. Preserve a failed
 * delivery for inspection and retry without reflecting payloads or API errors. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Slack } from "@durablehooks/notices/application/Slack";
import {
  Context,
  Section,
  SlackMessage,
} from "@durablehooks/notices/domain/SlackMessage";
import { SlackRef } from "@durablehooks/notices/domain/SlackRef";
import type { SignedRequest } from "@durablehooks/signatures/domain/SignedRequest";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import { Mac, SecureRandom } from "effect/crypto";
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import { notification, type Notification } from "./GitHub.ts";
import { Ledger, Thread } from "./Ledger.ts";
import { Settings, standard, type read } from "./Settings.ts";

const requestId = Schema.decodeUnknownOption(PrefixedId.prefix("req").schema);
const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const accepted = Response.empty({ status: 204 });
const retry = Response.text("Try again", { status: 503 });

export const announce = Effect.fn("Dogfood.announce")(function* (
  notice: Notification,
  request: Option.Option<string>,
) {
  const { repository, environment, channel } = yield* Settings;
  const ledger = yield* Ledger;
  const slack = yield* Slack;
  const repo = repository.toLowerCase();
  const key = JSON.stringify([repo, notice.key]);
  const thread =
    notice.threadKey && JSON.stringify([repo, channel, notice.threadKey]);
  const claim = yield* ledger.claim(key, thread);
  if (claim === "sent") return accepted;
  if (claim === "busy") return retry;
  const parent = thread
    ? Option.getOrUndefined(yield* ledger.thread(thread))
    : undefined;
  // A late rerun cannot close a newer failure. A second success without
  // another failure has nothing to recover.
  if (
    notice.attempt !== undefined &&
    ((parent?.attempt ?? 0) >= notice.attempt ||
      (notice.recovery && (!parent || parent.recovered)))
  ) {
    yield* ledger.release(key, claim.token);
    return accepted;
  }

  const links = notice.key.startsWith("polar:")
    ? []
    : [`<${notice.url}|Open on GitHub>`];
  if (Option.isSome(request))
    links.push(
      `<https://durablehooks.com/app/env/${environment}/requests/${request.value}|Inspect webhook>`,
    );
  const message = new SlackMessage({
    text: notice.text,
    blocks: [
      new Section({ text: notice.text }),
      ...(links.length ? [new Context({ elements: links })] : []),
    ],
  });
  // The parent read may have stalled. Only start a post if the lease
  // still covers the entire Slack timeout. A retry reads the thread anew.
  const remaining = claim.leaseUntilMillis - (yield* Clock.currentTimeMillis);
  if (remaining <= Duration.toMillis(SlackApi.timeout)) {
    yield* ledger.release(key, claim.token);
    return retry;
  }
  const posted = yield* slack
    .post(channel, message, {
      thread: parent && new SlackRef({ channel, ts: parent.ts }),
    })
    .pipe(
      Effect.catchTag("SlackRejected", (error) =>
        Effect.gen(function* () {
          if (
            !thread ||
            !parent ||
            error.status !== 200 ||
            error.reason !== "thread_not_found"
          )
            return yield* error;
          yield* ledger.forget(thread, parent.ts);
          return Option.none<SlackRef>();
        }),
      ),
      Effect.tapError(() => ledger.release(key, claim.token)),
    );
  if (Option.isNone(posted)) {
    yield* ledger.release(key, claim.token);
    return retry;
  }
  // Keep the lease on an uncertain write after Slack accepts the message.
  yield* ledger.sent(
    key,
    claim.token,
    thread
      ? {
          kind: parent ? "reply" : "root",
          thread: new Thread({
            ts: parent?.ts ?? posted.value.ts,
            attempt: notice.attempt ?? null,
            recovered: notice.recovery ?? false,
          }),
        }
      : undefined,
  );
  return accepted;
});

const receive = Effect.fn("Dogfood.receive")(function* (
  request: SignedRequest,
) {
  const { key, repository } = yield* Settings;
  const check = yield* standard.verify(request, [key], yield* DateTime.now);
  if (!check.verified) return Response.empty({ status: 401 });
  const { headers, body } = request;
  if (headers["x-durablehooks-test"] === "true") return accepted;
  if (headers["x-durablehooks-verified"] !== "true")
    return Response.empty({ status: 403 });
  const payload = parse(new TextDecoder().decode(body));
  if (Option.isNone(payload)) return Response.empty({ status: 400 });
  const notice = notification(
    headers["x-github-event"] ?? "",
    payload.value,
    repository,
  );
  if (Option.isNone(notice)) return accepted;
  return yield* announce(
    notice.value,
    requestId(headers["x-durablehooks-request-id"]),
  ).pipe(
    Effect.catchTags({
      LedgerError: () => Effect.succeed(retry),
      SlackRejected: () =>
        Effect.succeed(
          Response.text("Slack rejected the message", { status: 502 }),
        ),
      SlackUnavailable: ({ retryAfterSeconds }) =>
        Effect.succeed(
          Response.text("Slack unavailable", {
            status: 503,
            headers:
              retryAfterSeconds === null
                ? {}
                : { "retry-after": String(retryAfterSeconds) },
          }),
        ),
    }),
  );
});

const layer = HttpRouter.add(
  "POST",
  "/github",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    return yield* receive({
      headers: request.headers,
      body: new Uint8Array(yield* request.arrayBuffer),
    });
  }),
);

// Keep Slack redirects visible to the adapter. A second origin must never
// receive the bot credential, even on a 307.
export const routes = ({ settings, slack }: Effect.Success<typeof read>) =>
  layer.pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(
        Layer.succeed(Settings, settings),
        SlackApi.layer(Option.some(slack)).pipe(
          Layer.provide(FetchHttpClient.layer),
        ),
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Mac.layerWebCrypto.pipe(
          Layer.provideMerge(SecureRandom.layerWebCrypto),
        ),
      ),
    ),
  );
