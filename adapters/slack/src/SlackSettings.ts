/**
 * The deployment's Slack app: its bot token, and the address of Slack's
 * Web API (docs/notices.md, "Channels and settings"). Which channels
 * notices go to is not a setting: operators choose it in the control
 * plane, and it is kept in the control database (`ChannelChoices`).
 *
 * Read by two Workers, bound to each as secrets:
 *
 * - the notifier, which posts with it (`SlackApi.ts`);
 * - the admin Worker, which asks Slack which workspace the app is in and
 *   which channels it can see, so an operator chooses from a list
 *   (`SlackWorkspaceApi.ts`). It never posts.
 *
 * The two settings:
 *
 * - `DURABLEHOOKS_SLACK_BOT_TOKEN`: the app's Bot User OAuth Token,
 *   `xoxb-...`.
 * - `DURABLEHOOKS_SLACK_API_URL`: optional, and only for the tests, which
 *   stand in for Slack's Web API on this machine. Unset, it is Slack's own,
 *   `https://slack.com/api/`.
 *
 * No token is no Slack, which is not an error: under `alchemy dev`, in
 * every test that does not ask for Slack, and in a deploy without it, the
 * notifier logs what it would have posted and goes on, and the control
 * plane says the app is not set. An empty value is unset, as GitHub passes
 * an unset secret.
 *
 * The token is the app's credential: anyone who has it can post as the app
 * wherever it was invited, and list the channels it can see. So it is read
 * as `Redacted`, and no message here ever repeats it. It must be a bot
 * token (`xoxb-`); a user token or an app-level token is refused with what
 * to give instead. The API's address may be changed only to this machine
 * (`localhost`, `127.0.0.1`), so the token is sent nowhere but Slack. A
 * value that will not do stops the stack when it is planned, with what is
 * wrong, as the canary's settings do. The bootstrap stack checks the token
 * by the same rule (`tokenProblem`) before it gives CI it.
 */
import { Config, Effect, Option, Redacted, Result } from "effect";

/** The names the settings are read under, here, in CI and in the bootstrap. */
export const tokenName = "DURABLEHOOKS_SLACK_BOT_TOKEN";
export const apiUrlName = "DURABLEHOOKS_SLACK_API_URL";

/** Slack's Web API, which each method's name is appended to. */
export const slackApiUrl = "https://slack.com/api/";

/** The app's token, and the API it is sent to. */
export interface Settings {
  readonly token: Redacted.Redacted<string>;
  /** Slack's Web API, ending in `/`: a method's name is appended to it. */
  readonly apiUrl: URL;
}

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

/** A value as given: unset and empty alike are `None`. */
export const given = (value: Option.Option<string>): Option.Option<string> =>
  Option.filter(
    Option.map(value, (text) => text.trim()),
    (text) => text !== "",
  );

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
  readonly apiUrl: Option.Option<string>;
}): Result.Result<Option.Option<Settings>, string> => {
  const token = given(Option.map(values.token, Redacted.value));
  if (Option.isNone(token)) {
    return Result.succeed(Option.none());
  }
  const problem = tokenProblem(tokenName, token.value);
  if (Option.isSome(problem)) {
    return Result.fail(problem.value);
  }
  return Result.map(apiUrlOf(given(values.apiUrl)), (apiUrl) =>
    Option.some({ token: Redacted.make(token.value), apiUrl }),
  );
};

/**
 * The settings as a Worker's outer Effect reads them, so Alchemy binds
 * them to it (as secrets, as it binds every `Config` read there). Settings
 * that cannot be used stop the stack when it is planned.
 */
export const settings = Effect.gen(function* () {
  const token = yield* Config.option(Config.Redacted(tokenName));
  const apiUrl = yield* Config.option(Config.String(apiUrlName));
  const read = settingsOf({ token, apiUrl });
  if (Result.isFailure(read)) {
    return yield* Effect.die(new Error(read.failure));
  }
  return read.success;
});
