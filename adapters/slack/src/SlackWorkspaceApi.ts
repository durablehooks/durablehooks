/**
 * The `SlackWorkspace` port over the Slack app's Web API, for the control
 * plane's Settings: which workspace and bot the token is (`auth.test`, which
 * needs no scope), and the channels the app can see
 * (`conversations.list`, which needs `channels:read` for public channels
 * and `groups:read` for private ones; docs/slack-app.yaml).
 *
 * Both are sent as forms, as Slack's read methods take their arguments,
 * with the token in the `Authorization` header, through the notifier's
 * own caller (`SlackApi.makeCall`): the same timeout, the same sorting of
 * answers into `SlackUnavailable` and `SlackRejected`, no span of the HTTP
 * client and no trace context, and the token in no failure. An app
 * installed before it had the read scopes is answered `missing_scope`, a
 * `SlackRejected` the control plane shows: the app must be reinstalled.
 *
 * The channels are public and private ones, archived left out
 * (`exclude_archived`), `pageSize` at a time and at most `maxPages`
 * pages, each call bounded as every call is: a workspace with more than
 * that is listed in part, and says so (`complete: false`). An answer that
 * is not the shape Slack documents is `SlackUnavailable`, as one that is
 * not its JSON is.
 */
import { SlackUnavailable } from "@durablehooks/notices/application/Slack";
import { SlackWorkspace } from "@durablehooks/notices/application/SlackWorkspace";
import {
  ChannelListing,
  ListedChannel,
  SlackIdentity,
} from "@durablehooks/notices/domain/SlackChannels";
import { Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";
import { makeCall } from "./SlackApi.ts";
import type { Settings } from "./SlackSettings.ts";

/** How many channels one call asks for: the most Slack recommends. */
export const pageSize = 200;

/** How many pages are read at most: a thousand channels. */
export const maxPages = 5;

/** `auth.test`'s answer, as much of it as is read. */
const Identity = Schema.Struct({
  team: Schema.String,
  team_id: Schema.String,
  url: Schema.optional(Schema.String),
  user: Schema.String,
  bot_id: Schema.optional(Schema.String),
});
const decodeIdentity = Schema.decodeUnknownEffect(Identity);

/** One page of `conversations.list`. */
const Page = Schema.Struct({
  channels: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      is_private: Schema.optional(Schema.Boolean),
      is_member: Schema.optional(Schema.Boolean),
      is_archived: Schema.optional(Schema.Boolean),
    }),
  ),
  response_metadata: Schema.optional(
    Schema.Struct({ next_cursor: Schema.optional(Schema.String) }),
  ),
});
const decodePage = Schema.decodeUnknownEffect(Page);

/** An answer that is not the shape Slack documents. */
const unreadable = (method: string) => () =>
  new SlackUnavailable({
    status: 200,
    retryAfterSeconds: null,
    reason: `Slack's answer to ${method} could not be read`,
  });

/** `SlackWorkspace` on the app these settings name. */
export const layer = (
  settings: Settings,
): Layer.Layer<SlackWorkspace, never, HttpClient.HttpClient> =>
  Layer.effect(
    SlackWorkspace,
    Effect.gen(function* () {
      const call = makeCall(settings, yield* HttpClient.HttpClient);

      const identity = Effect.gen(function* () {
        const answer = yield* decodeIdentity(
          yield* call("auth.test", { form: {} }),
        ).pipe(Effect.mapError(unreadable("auth.test")));
        return new SlackIdentity({
          team: answer.team,
          teamId: answer.team_id,
          url: answer.url ?? null,
          bot: answer.user,
          botId: answer.bot_id ?? null,
        });
      }).pipe(Effect.withSpan("SlackWorkspace.identity"));

      const channels = Effect.gen(function* () {
        const listed: Array<ListedChannel> = [];
        let cursor = "";
        for (let page = 0; page < maxPages; page++) {
          const answer = yield* decodePage(
            yield* call("conversations.list", {
              form: {
                types: "public_channel,private_channel",
                exclude_archived: "true",
                limit: String(pageSize),
                ...(cursor === "" ? {} : { cursor }),
              },
            }),
          ).pipe(Effect.mapError(unreadable("conversations.list")));
          for (const each of answer.channels) {
            if (each.is_archived === true) continue;
            listed.push(
              new ListedChannel({
                id: each.id,
                name: each.name,
                private: each.is_private ?? false,
                member: each.is_member ?? false,
              }),
            );
          }
          cursor = answer.response_metadata?.next_cursor ?? "";
          if (cursor === "") {
            break;
          }
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.slack.channels": listed.length,
          "durablehooks.slack.complete": cursor === "",
        });
        return new ChannelListing({
          channels: listed.sort((a, b) => a.name.localeCompare(b.name)),
          complete: cursor === "",
        });
      }).pipe(Effect.withSpan("SlackWorkspace.channels"));

      return SlackWorkspace.of({ identity, channels });
    }),
  );
