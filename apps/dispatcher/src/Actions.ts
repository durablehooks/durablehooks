/** Run transformations and Slack posts as ordinary leased deliveries.
 * Only the stored verification verdict authorizes a publication. Only a
 * publication with internal provenance may reach the dedicated bot. */
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Responded, keptHeaders } from "@durablehooks/delivery/domain/Attempt";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Client } from "@durablehooks/environment/EnvironmentClient";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { EventKey } from "@durablehooks/routing/domain/Publication";
import { Repository, Notification } from "@durablehooks/routing/domain/GitHub";
import { announce } from "@durablehooks/slack/Announce";
import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";

const read = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const repo = Schema.decodeUnknownOption(
  Schema.Struct({ repository: Schema.Struct({ full_name: Repository }) }),
);
const event = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("github.notice"),
    id: EventKey,
    data: Notification,
  }),
);
const respond = (status: number, body = "") =>
  new Responded({
    status,
    contentType: body ? "text/plain" : null,
    bodyExcerpt: new TextEncoder().encode(body),
  });
// Bound event IDs even for a maximum-length repository and numeric run IDs.
const keyOf = Effect.fn("Actions.keyOf")(function* (
  repository: Repository,
  key: string,
) {
  const bytes = new TextEncoder().encode(repository.toLowerCase() + "/" + key);
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", bytes),
  );
  return EventKey.make("github:" + Hex.encode(new Uint8Array(digest)));
});
const handle = Effect.fn("Actions.handle")(function* (
  job: DispatchJob,
  environment: EnvironmentId,
  client: Pick<Client, "getRequest" | "publish" | "getRouting">,
  config: Effect.Success<typeof Actions.configured>,
) {
  const request = yield* client.getRequest(job.requestId);
  if (request.test) return respond(204);
  const body = read(new TextDecoder().decode(request.body));
  if (Option.isNone(body)) return respond(400);
  const target = Actions.publication(job.url);
  if (target) {
    const verdict = request.verification;
    if (
      verdict?.status !== "verified" ||
      verdict.mode !== "enforce" ||
      verdict.scheme !== "github"
    )
      return respond(403);
    const kind = request.headers["x-github-event"] ?? "";
    const { filter, recipient } = target;
    const parsed = repo(body.value);
    if (Option.isNone(parsed)) return respond(204);
    const repository = parsed.value.repository.full_name;
    const notice = Actions.match(filter, kind, body.value, repository);
    if (Option.isNone(notice)) return respond(204);
    const { definition } = yield* client.getRouting();
    const subscribers = definition.subscribers(recipient, "github.notice");
    if (!subscribers.length)
      return respond(409, "No subscriber for github.notice");
    if (
      subscribers.some((d) => d.url.startsWith(Actions.root)) &&
      (!config ||
        config.environment !== environment ||
        config.action.repository.toLowerCase() !== repository.toLowerCase())
    )
      return respond(403);
    const data = yield* Schema.encodeEffect(Notification)(notice.value);
    const result = yield* client.publish(
      {
        recipient,
        id: yield* keyOf(repository, notice.value.key),
        type: "github.notice",
        data,
      },
      request.id,
    );
    return respond(result.deliveries.length ? 200 : 409, result.request.id);
  }
  if (
    !config ||
    environment !== config.environment ||
    job.url !== Actions.slack(config.action) ||
    request.source !== "@team"
  )
    return respond(403);
  const parent = Schema.decodeUnknownOption(RequestId)(
    request.headers["x-durablehooks-parent"],
  );
  const parsed = event(body.value);
  if (Option.isNone(parent) || Option.isNone(parsed)) return respond(403);
  const { id, data } = parsed.value;
  const repository = config.action.repository;
  if (
    id !== (yield* keyOf(repository, data.key)) ||
    !data.url
      .toLowerCase()
      .startsWith("https://github.com/" + repository.toLowerCase() + "/") ||
    /[<>&@\r\n]/.test(data.text)
  )
    return respond(403);
  const result = yield* announce(
    {
      environment,
      repository,
      channel: config.action.channel,
      scope: environment,
    },
    data,
    parent,
  );
  return respond(result.status);
});
export const send = Effect.fn("Actions.send")(function* (
  ...args: Parameters<typeof handle>
) {
  const startedAt = yield* DateTime.now;
  const start = yield* Clock.currentTimeMillis;
  const outcome = yield* handle(...args).pipe(
    Effect.catchTag("SlackUnavailable", ({ retryAfterSeconds }) =>
      Effect.succeed(
        new Responded({
          ...respond(503),
          headers: keptHeaders(
            retryAfterSeconds === null
              ? []
              : [["retry-after", String(retryAfterSeconds)]],
          ),
        }),
      ),
    ),
    Effect.catchTag("SlackRejected", () => Effect.succeed(respond(502))),
    Effect.catchTag("EventConflict", () =>
      Effect.succeed(respond(409, "Event ID already used")),
    ),
    Effect.catch(() => Effect.succeed(respond(503))),
  );
  return {
    startedAt,
    durationMillis: Math.max(0, (yield* Clock.currentTimeMillis) - start),
    outcome,
  };
});
