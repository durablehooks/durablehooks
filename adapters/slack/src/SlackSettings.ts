/**
 * The deployment's Slack: the app's bot token, and the channel each kind
 * of notice is posted to (docs/notices.md, "Settings").
 *
 * Read by the notifier Worker and nowhere else:
 *
 * - `DURABLEHOOKS_SLACK_BOT_TOKEN`: the app's Bot User OAuth Token,
 *   `xoxb-...`.
 * - `DURABLEHOOKS_SLACK_CHANNEL`: the ID of the channel for everything.
 * - `DURABLEHOOKS_SLACK_ALERTS_CHANNEL`: optional, the ID of the channel
 *   alerts go to instead; unset, they go to the first.
 * - `DURABLEHOOKS_SLACK_API_URL`: optional, and only for the tests, which
 *   stand in for Slack's Web API on this machine. Unset, it is Slack's own,
 *   `https://slack.com/api/`.
 *
 * Neither token nor channel is no Slack, which is not an error: under
 * `alchemy dev`, in every test that does not ask for Slack, and in a deploy
 * without the settings, the notifier logs what it would have posted and
 * goes on. An empty value is unset, as GitHub passes an unset secret or
 * variable. The token without a channel, a channel without the token, and
 * the alerts channel alone are refused: notices would have nowhere to go,
 * or nothing to post with.
 *
 * The token is the app's credential: anyone who has it can post as the app
 * wherever it was invited. So it is read as `Redacted`, and no message here
 * ever repeats it. It must be a bot token (`xoxb-`); a user token or an
 * app-level token is refused with what to give instead. A channel is given
 * by its ID, which does not change when the channel is renamed; a name
 * (`#growth`) is refused with where to find the ID. The API's address may
 * be changed only to this machine (`localhost`, `127.0.0.1`), so the token
 * is sent nowhere but Slack. A value that will not do stops the stack when
 * it is planned, with what is wrong, as the canary's settings do
 * (`apps/admin/src/Canary.ts`). The bootstrap stack checks the token and
 * the channels by the same rules (`problemOf`) before it gives CI them.
 */
import type { Channel } from "@durablehooks/notices/domain/Channel";
import { Config, Effect, Option, Redacted, Result } from "effect";

/** The names the settings are read under, here, in CI and in the bootstrap. */
export const tokenName = "DURABLEHOOKS_SLACK_BOT_TOKEN";
export const channelName = "DURABLEHOOKS_SLACK_CHANNEL";
export const alertsChannelName = "DURABLEHOOKS_SLACK_ALERTS_CHANNEL";
export const apiUrlName = "DURABLEHOOKS_SLACK_API_URL";

/** Slack's Web API, which each method's name is appended to. */
export const slackApiUrl = "https://slack.com/api/";

/** The app's token, where it posts, and through which API. */
export interface Settings {
  readonly token: Redacted.Redacted<string>;
  /** Slack's Web API, ending in `/`: a method's name is appended to it. */
  readonly apiUrl: URL;
  /** The ID of each channel's Slack channel. */
  readonly growth: string;
  readonly alerts: string;
}

/** The ID of the Slack channel a channel is posted to. */
export const channelFor = (settings: Settings, channel: Channel) =>
  settings[channel];

/** Where to find a channel's ID, for every message that asks for one. */
const whereIsTheId =
  "In Slack, open the channel's details: its ID (C...) is at the bottom.";

/**
 * What is wrong with a bot token, or `None` if it will do. The reason never
 * repeats the token.
 */
export const tokenProblem = (
  name: string,
  text: string,
): Option.Option<string> => {
  if (/\s/.test(text)) {
    return Option.some(
      `${name} must be one token, with no spaces or line breaks in it.`,
    );
  }
  const whereIsTheToken =
    "Give the app's Bot User OAuth Token, which starts xoxb-, from the app's OAuth & Permissions page.";
  if (text.startsWith("xoxp-")) {
    return Option.some(
      `${name} is a user token (xoxp-), which would post as a person. ${whereIsTheToken}`,
    );
  }
  if (text.startsWith("xapp-")) {
    return Option.some(
      `${name} is an app-level token (xapp-), which cannot post. ${whereIsTheToken}`,
    );
  }
  if (!/^xoxb-./.test(text)) {
    return Option.some(`${name} is not a bot token. ${whereIsTheToken}`);
  }
  return Option.none();
};

/**
 * What is wrong with a channel's ID, or `None` if it will do: `C...`, or
 * `G...` for a private channel made before Slack gave those `C` too.
 */
export const channelIdProblem = (
  name: string,
  text: string,
): Option.Option<string> => {
  if (text.startsWith("#")) {
    return Option.some(
      `${name} is a channel's name. Give its ID instead, which stays the same when the channel is renamed. ${whereIsTheId}`,
    );
  }
  if (!/^[CG][A-Z0-9]{8,}$/.test(text)) {
    return Option.some(`${name} is not a channel's ID. ${whereIsTheId}`);
  }
  return Option.none();
};

/** The three settings that say where and how to post, as given. */
export interface Given {
  readonly token: Option.Option<string>;
  readonly channel: Option.Option<string>;
  readonly alertsChannel: Option.Option<string>;
}

/** A value as given: unset and empty alike are `None`. */
export const given = (value: Option.Option<string>): Option.Option<string> =>
  Option.filter(
    Option.map(value, (text) => text.trim()),
    (text) => text !== "",
  );

/**
 * What is wrong with the token and the channels together, or `None` if
 * they will do: both or neither, the alerts channel never alone, and each
 * one given as its own rule says. The notifier and the bootstrap both ask.
 */
export const problemOf = (values: Given): Option.Option<string> => {
  const { token, channel, alertsChannel } = values;
  if (Option.isNone(token) && Option.isNone(channel)) {
    return Option.isSome(alertsChannel)
      ? Option.some(
          `${alertsChannelName} is set and ${tokenName} and ${channelName} are not. Set the token and ${channelName} for everything, and ${alertsChannelName} only to send alerts elsewhere.`,
        )
      : Option.none();
  }
  if (Option.isNone(channel)) {
    return Option.some(
      `${tokenName} is set and ${channelName} is not. Give the ID of the channel for everything, or neither for no Slack.`,
    );
  }
  if (Option.isNone(token)) {
    return Option.some(
      `${channelName} is set and ${tokenName} is not. Give the app's bot token, or neither for no Slack.`,
    );
  }
  const problems = [
    tokenProblem(tokenName, token.value),
    channelIdProblem(channelName, channel.value),
    Option.flatMap(alertsChannel, (id) =>
      channelIdProblem(alertsChannelName, id),
    ),
  ];
  return Option.firstSomeOf(problems);
};

/**
 * Slack's Web API from what was given: Slack's own when unset, or, for the
 * tests, an `http(s)` origin on this machine, with a path ending in `/`.
 */
export const apiUrlOf = (
  value: Option.Option<string>,
): Result.Result<URL, string> => {
  if (Option.isNone(value)) {
    return Result.succeed(new URL(slackApiUrl));
  }
  const refused = `${apiUrlName} may only be a stand-in for Slack on this machine (http://127.0.0.1:<port>/...), for the tests. Leave it unset to post to Slack.`;
  if (!URL.canParse(value.value)) {
    return Result.fail(refused);
  }
  const url = new URL(value.value);
  const local =
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "";
  if (!local) {
    return Result.fail(refused);
  }
  if (!url.pathname.endsWith("/")) {
    url.pathname = `${url.pathname}/`;
  }
  return Result.succeed(url);
};

/**
 * The settings from what the stack was given: `None` for no Slack, or the
 * reason they cannot be used.
 */
export const settingsOf = (values: {
  readonly token: Option.Option<Redacted.Redacted<string>>;
  readonly channel: Option.Option<string>;
  readonly alertsChannel: Option.Option<string>;
  readonly apiUrl: Option.Option<string>;
}): Result.Result<Option.Option<Settings>, string> => {
  const token = given(Option.map(values.token, Redacted.value));
  const channel = given(values.channel);
  const alertsChannel = given(values.alertsChannel);
  const problem = problemOf({ token, channel, alertsChannel });
  if (Option.isSome(problem)) {
    return Result.fail(problem.value);
  }
  if (Option.isNone(token) || Option.isNone(channel)) {
    return Result.succeed(Option.none());
  }
  return Result.map(apiUrlOf(given(values.apiUrl)), (apiUrl) =>
    Option.some({
      token: Redacted.make(token.value),
      apiUrl,
      growth: channel.value,
      alerts: Option.getOrElse(alertsChannel, () => channel.value),
    }),
  );
};

/**
 * The settings as the notifier's outer Effect reads them, so Alchemy binds
 * them to it (as secrets, as it binds every `Config` read there). Settings
 * that cannot be used stop the stack when it is planned.
 */
export const settings = Effect.gen(function* () {
  const token = yield* Config.option(Config.Redacted(tokenName));
  const channel = yield* Config.option(Config.String(channelName));
  const alertsChannel = yield* Config.option(Config.String(alertsChannelName));
  const apiUrl = yield* Config.option(Config.String(apiUrlName));
  const read = settingsOf({ token, channel, alertsChannel, apiUrl });
  if (Result.isFailure(read)) {
    return yield* Effect.die(new Error(read.failure));
  }
  return read.success;
});
