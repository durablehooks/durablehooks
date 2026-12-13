/** Run transformations and Slack posts as ordinary leased deliveries.
 * Only the stored verification verdict authorizes a publication. Only a
 * publication with internal provenance may reach the dedicated bot. */
import type { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Responded, keptHeaders } from "@durablehooks/delivery/domain/Attempt";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Client } from "@durablehooks/environment/EnvironmentClient";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { bodyOf, EventKey } from "@durablehooks/routing/domain/Publication";
import { Repository, Notification } from "@durablehooks/routing/domain/GitHub";
import { announce } from "@durablehooks/slack/Announce";
import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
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
type Bot = NonNullable<Effect.Success<typeof Actions.configured>> & {
  readonly githubSecret: Redacted.Redacted<string>;
};
// Environment writers can replace any source secret. Only the deployment
// can enroll a GitHub webhook for this bot. Verify the original bytes.
const signature = Schema.decodeUnknownOption(Schema.Uint8ArrayFromHex);
const hmac = (bot: Bot) =>
  crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(Redacted.value(bot.githubSecret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
// This prefix cannot start a JSON webhook. Bind the attestation to the
// exact stored bytes, original request and current deployment scope.
const evidence = (bot: Bot, parent: RequestId, body: string) =>
  new TextEncoder().encode(
    "durablehooks.slack.v1\0" +
      JSON.stringify([
        bot.environment,
        bot.action.source,
        Actions.slack(bot.action),
        parent,
        body,
      ]),
  );
const approved = Effect.fn("Actions.approved")(function* (
  request: ReceivedRequest,
  bot: Bot,
) {
  if (request.source !== bot.action.source || request.test) return false;
  const header = request.headers["x-hub-signature-256"];
  if (!header?.startsWith("sha256=") || header.length !== 71) return false;
  const bytes = signature(header.slice(7));
  if (Option.isNone(bytes)) return false;
  return yield* Effect.promise(async () => {
    const key = await hmac(bot);
    return crypto.subtle.verify(
      "HMAC",
      key,
      new Uint8Array(bytes.value),
      new Uint8Array(request.body),
    );
  });
});
const handle = Effect.fn("Actions.handle")(function* (
  job: DispatchJob,
  environment: EnvironmentId,
  client: Pick<Client, "getRequest" | "publish" | "getRouting">,
  config: Bot | undefined,
) {
  const request = yield* client.getRequest(job.requestId);
  if (request.test) return respond(204);
  const body = read(new TextDecoder().decode(request.body));
  if (Option.isNone(body)) return respond(400);
  const target = Actions.publication(job.url);
  if (target) {
    if (
      !job.claimId ||
      job.queuedVersion === undefined ||
      !job.queuedSubscribers
    )
      return respond(409, "Replay the request to select subscribers");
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
    const { version } = yield* client.getRouting();
    // Keep the bot's receipt namespace independent even while its
    // subscription is absent or temporarily replaced by an HTTP endpoint.
    const botApproved =
      recipient === "team" &&
      config?.environment === environment &&
      config.action.repository.toLowerCase() === repository.toLowerCase() &&
      (yield* approved(request, config));
    const publication = {
      recipient,
      id: yield* keyOf(repository, notice.value.key),
      type: "github.notice",
      data: yield* Schema.encodeEffect(Notification)(notice.value),
    };
    const approval = botApproved
      ? yield* Effect.promise(async () =>
          Hex.encode(
            new Uint8Array(
              await crypto.subtle.sign(
                "HMAC",
                await hmac(config),
                evidence(config, request.id, bodyOf(publication)),
              ),
            ),
          ),
        )
      : undefined;
    const result = yield* client.publish(publication, {
      parent: request.id,
      deliveryId: job.deliveryId,
      claimId: job.claimId,
      version,
      ...(approval ? { approval } : {}),
      queuedVersion: job.queuedVersion,
      queuedSubscribers: job.queuedSubscribers,
    });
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
  // Retention may already have deleted the incoming webhook.
  const proof = signature(request.headers["x-durablehooks-approval"]);
  if (
    Option.isNone(proof) ||
    !(yield* Effect.promise(async () =>
      crypto.subtle.verify(
        "HMAC",
        await hmac(config),
        new Uint8Array(proof.value),
        evidence(config, parent.value, new TextDecoder().decode(request.body)),
      ),
    ))
  )
    return respond(403);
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
    Effect.catchTag("EventConflict", ({ message }) =>
      Effect.succeed(respond(409, message)),
    ),
    Effect.catch(() => Effect.succeed(respond(503))),
  );
  return {
    startedAt,
    durationMillis: Math.max(0, (yield* Clock.currentTimeMillis) - start),
    outcome,
  };
});
