/** Standalone migration path. Two verified provider destinations publish
 * minimal app events. Only the independently signed sink can call Slack. */
import { createHash } from "node:crypto";
import type { Key } from "@durablehooks/signatures/domain/Key";
import { DateTime, Effect, Option, Redacted, Schema } from "effect";
import {
  notification,
  Notification,
} from "@durablehooks/routing/domain/GitHub";
import { announce } from "./Receiver.ts";
import { Settings, standard } from "./Settings.ts";

const messages = new Map([
  ["subscription.created", "Subscription created"],
  ["subscription.active", "Subscription activated"],
  ["subscription.cycled", "Subscription renewed"],
  ["subscription.canceled", "Subscription canceled"],
  ["subscription.revoked", "Subscription revoked"],
]);
const polar = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.String }),
);
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);
const envelope = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    type: Schema.Literals(["github.notice", "polar.notice"]),
    data: Notification,
  }),
);
const receipt = Schema.decodeUnknownOption(
  Schema.Struct({ deliveries: Schema.NonEmptyArray(Schema.String) }),
);
const accepted = () => new Response(null, { status: 204 });
const retry = () => new Response(null, { status: 503 });
const bad = () => new Response(null, { status: 400 });

export const handle = Effect.fn("NotificationRelay.handle")(function* (
  request: Request,
  config: {
    readonly github: Key;
    readonly polar: Key;
    readonly api: URL;
    readonly token: Redacted.Redacted<string>;
  },
) {
  const { key, repository, environment } = yield* Settings;
  const path = new URL(request.url).pathname;
  if (
    request.method !== "POST" ||
    !["/github", "/polar", "/notify"].includes(path)
  )
    return new Response(null, { status: 404 });
  const headers = Object.fromEntries(request.headers);
  const body = new Uint8Array(
    yield* Effect.promise(() => request.arrayBuffer()),
  );
  const signer =
    path === "/github" ? config.github : path === "/polar" ? config.polar : key;
  const verdict = yield* standard.verify(
    { body, headers },
    [signer],
    yield* DateTime.now,
  );
  if (!verdict.verified) return new Response(null, { status: 401 });
  if (headers["x-durablehooks-test"] === "true") return accepted();
  const payload = decode(new TextDecoder().decode(body));
  if (Option.isNone(payload)) return bad();
  if (path === "/notify") {
    const event = envelope(payload.value);
    if (Option.isNone(event)) return bad();
    const { id, type, data } = event.value;
    if (id !== data.key || /[<>&@\r\n]/.test(data.text)) return bad();
    if (type === "github.notice") {
      if (
        !id.startsWith("github:") ||
        !data.url.startsWith("https://github.com/" + repository + "/") ||
        !/^[\w/:.-]+$/.test(data.url)
      )
        return bad();
    } else if (
      !id.startsWith("polar:") ||
      ![...messages.values()].includes(data.text) ||
      data.threadKey !== undefined
    )
      return bad();
    const result = yield* announce(data, Option.none()).pipe(
      Effect.map((response) => new Response(null, { status: response.status })),
      Effect.catchTags({
        LedgerError: () => Effect.succeed(retry()),
        SlackRejected: () =>
          Effect.succeed(new Response(null, { status: 502 })),
        SlackUnavailable: ({ retryAfterSeconds }) =>
          Effect.succeed(
            new Response(null, {
              status: 503,
              headers:
                retryAfterSeconds === null
                  ? {}
                  : { "retry-after": String(retryAfterSeconds) },
            }),
          ),
      }),
    );
    return result;
  }
  if (headers["x-durablehooks-verified"] !== "true")
    return new Response(null, { status: 403 });
  const event =
    path === "/github"
      ? notification(headers["x-github-event"] ?? "", payload.value, repository)
      : Option.flatMap(polar(payload.value), ({ type }) => {
          const text = messages.get(type);
          const id = headers["webhook-id"];
          return text && id
            ? Option.some(
                new Notification({
                  key: "polar:" + createHash("sha256").update(id).digest("hex"),
                  text,
                  url: "",
                }),
              )
            : Option.none();
        });
  if (Option.isNone(event)) return accepted();
  const notice = event.value;
  // An ambiguous timeout can retry the same application event. Never
  // relay the API error, bot credential or original customer payload.
  return yield* Effect.tryPromise({
    try: async () => {
      const response = await fetch(
        new URL("/v1/environments/" + environment + "/events", config.api),
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + Redacted.value(config.token),
          },
          body: JSON.stringify({
            recipient: "team",
            type: path === "/github" ? "github.notice" : "polar.notice",
            id: notice.key,
            data: notice,
          }),
        },
      );
      return response.ok && Option.isSome(receipt(await response.json()))
        ? accepted()
        : retry();
    },
    catch: retry,
  }).pipe(Effect.catch((error) => Effect.succeed(error)));
});
