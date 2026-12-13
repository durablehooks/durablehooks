/** Reserved addresses are instructions to the queue consumer. They use
 * .invalid so an older dispatcher can never forward a payload to a host. */
import { Repository, notification } from "./GitHub.ts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Config, Effect, Option, Schema } from "effect";
import { Recipient, SourceName } from "./Names.ts";

export const Action = Schema.Struct({
  source: SourceName,
  repository: Repository,
  channel: Schema.String.check(Schema.isPattern(/^[CG][A-Z0-9]{8,}$/)),
});
export type Action = typeof Action.Type;
export const configured = Effect.gen(function* () {
  const environment = yield* Config.String("DH_ACTION_ENVIRONMENT").pipe(
    Config.withDefault(""),
  );
  if (!environment) return undefined;
  return {
    environment: yield* Schema.decodeUnknownEffect(EnvironmentId)(
      environment,
    ).pipe(Effect.orDie),
    action: yield* Schema.decodeUnknownEffect(Action)({
      source: yield* Config.String("DH_ACTION_SOURCE"),
      repository: yield* Config.String("DH_ACTION_REPOSITORY"),
      channel: yield* Config.String("DH_ACTION_CHANNEL"),
    }).pipe(Effect.orDie),
  };
});
export const root = "https://actions.invalid/";
export const slack = (action: Action) =>
  root + "slack/" + action.channel + "/" + action.repository;
export const filters = Schema.Literals([
  "all",
  "workflow_run",
  "failures",
  "pull_request",
  "pull_request_review",
  "release",
  "issues",
  "star",
  "fork",
]);
export const publish = (recipient: string, filter: string) =>
  root + "github/" + recipient + "/" + filter;
const route = Schema.Struct({ recipient: Recipient, filter: filters });
export const publication = (url: string) => {
  if (!url.startsWith(root + "github/")) return undefined;
  const [recipient, filter] = url.slice((root + "github/").length).split("/");
  const parsed = Schema.decodeUnknownOption(route)({ recipient, filter });
  return Option.isSome(parsed) &&
    publish(parsed.value.recipient, parsed.value.filter) === url
    ? parsed.value
    : undefined;
};
export const internal = (url: string) =>
  publication(url) !== undefined ||
  /^https:\/\/actions\.invalid\/slack\/[CG][A-Z0-9]{8,}\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(
    url,
  );

/** A dry run and a real delivery make the same filtering decision. */
const failure = Schema.is(
  Schema.Struct({
    workflow_run: Schema.Struct({
      conclusion: Schema.Literals(["failure", "timed_out", "startup_failure"]),
    }),
  }),
);
export const match = (
  filter: typeof filters.Type,
  kind: string,
  body: unknown,
  repository: Repository,
) => {
  if (
    filter === "failures"
      ? kind !== "workflow_run" || !failure(body)
      : filter !== "all" && filter !== kind
  )
    return Option.none();
  return notification(kind, body, repository);
};
export const describe = (url: string) => {
  const target = publication(url);
  if (target) return "Publish github.notice to " + target.recipient;
  if (internal(url))
    return "Slack · " + url.slice((root + "slack/").length).split("/")[0];
  return url;
};
