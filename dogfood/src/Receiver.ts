/** Verify both hops before processing a notification. Preserve a failed
 * delivery for inspection and retry without reflecting payloads or API errors. */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { announce as post } from "@durablehooks/slack/Announce";
import type { SignedRequest } from "@durablehooks/signatures/domain/SignedRequest";
import * as SlackApi from "@durablehooks/slack/SlackApi";
import { Mac, SecureRandom } from "effect/crypto";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import {
  notification,
  type Notification,
} from "@durablehooks/routing/domain/GitHub";

import { Settings, standard, type read } from "./Settings.ts";

const requestId = Schema.decodeUnknownOption(PrefixedId.prefix("req").schema);
const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const accepted = Response.empty({ status: 204 });
const retry = Response.text("Try again", { status: 503 });

export const announce = Effect.fn("Dogfood.announce")(function* (
  notice: Notification,
  request: Option.Option<string>,
) {
  return yield* post(yield* Settings, notice, request);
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
