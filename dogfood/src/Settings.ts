/** Configuration specific to this destination. The operator bot and its
 * channel settings belong to a different deployment. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SlackChannelId } from "@durablehooks/notices/domain/SlackChannels";
import type { Key } from "@durablehooks/signatures/domain/Key";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import * as SlackSettings from "@durablehooks/slack/SlackSettings";
import { Config, Context, Effect, Option, Redacted, Result } from "effect";
import { Repository } from "@durablehooks/routing/domain/GitHub";

export const standard = Presets.resolve("standard-webhooks");

export class Settings extends Context.Service<
  Settings,
  {
    readonly repository: Repository;
    readonly channel: SlackChannelId;
    readonly environment: EnvironmentId;
    readonly key: Key;
  }
>()("dogfood/Settings") {}

export const read = Effect.gen(function* () {
  const repository = yield* Config.schema(
    Repository,
    "DOGFOOD_GITHUB_REPOSITORY",
  );
  const channel = yield* Config.schema(SlackChannelId, "DOGFOOD_SLACK_CHANNEL");
  const environment = yield* Config.schema(
    EnvironmentId,
    "DOGFOOD_ENVIRONMENT_ID",
  );
  const secret = yield* Config.Redacted("DOGFOOD_SIGNING_SECRET");
  const key = standard.key(secret, "current");
  if (
    Result.isFailure(key) ||
    !Redacted.value(secret).startsWith("whsec_") ||
    Redacted.value(key.success.bytes).length !== 32
  )
    return yield* Effect.die(
      "Set DOGFOOD_SIGNING_SECRET to the destination signing secret.",
    );
  const apiUrl = yield* Config.option(Config.String("DOGFOOD_SLACK_API_URL"));
  const token = Option.isSome(apiUrl)
    ? Redacted.make("xoxb-local")
    : yield* Config.Redacted("DOGFOOD_SLACK_BOT_TOKEN");
  const slack = SlackSettings.settingsOf({ token: Option.some(token), apiUrl });
  if (
    Result.isFailure(slack) ||
    Option.isNone(slack.success) ||
    (Option.isSome(apiUrl) && apiUrl.value.trim() === "")
  )
    return yield* Effect.die(
      "Check DOGFOOD_SLACK_BOT_TOKEN or the local DOGFOOD_SLACK_API_URL.",
    );
  return {
    settings: Settings.of({
      repository,
      channel,
      environment,
      key: key.success,
    }),
    slack: slack.success.value,
  };
});
