/**
 * What Acme's bootstrap is told, checked before anything is planned: the
 * four things only whoever runs the service knows, and that no stack can
 * make for itself.
 *
 * Three come from the hosted service, where Acme is a customer like any
 * other: its API's address, the environment Acme sends to, and a key of
 * that environment (made with `dh`, shown once). The fourth is where Acme
 * itself is served, in its own account, which the service's control plane
 * reads its report from.
 *
 * They are checked here, as data, so a mistyped one stops the run with what
 * is wrong, instead of becoming a secret CI deploys with and fails on.
 *
 * A fifth is optional: `ACME_SLACK_WEBHOOK_URL`, the Slack channel Acme
 * tells what it finds (`acme/README.md`, "Slack"). Acme posts through an
 * incoming webhook of its own, not the service's Slack app, so that it
 * shares no credential with the service it watches. Given, it must be
 * Slack's own address (`webhookUrlProblem`), and it is never repeated in a
 * message: the address is the channel's credential.
 */
import { Option, Redacted, Result, Schema } from "effect";

/** An origin over `https`: scheme and host, with no path, query or credentials. */
const HttpsOrigin = Schema.String.check(
  Schema.makeFilter((text: string) => {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return "an address, such as https://example.com";
    }
    if (url.protocol !== "https:") {
      return "an https:// address: a key or a token is sent to it";
    }
    if (
      (url.pathname !== "/" && url.pathname !== "") ||
      url.search !== "" ||
      url.hash !== "" ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return "an origin alone, with no path, query or credentials";
    }
    return true;
  }),
);

/** Trailing slashes off, as both ends compare and join it. */
const origin = (text: string): string => new URL(text).origin;

export const AcmeSettings = Schema.Struct({
  /** The service's API: `https://api.durablehooks.workers.dev`. */
  apiUrl: HttpsOrigin,
  /** The environment Acme sends to, as the API names it. */
  environmentId: Schema.String.check(Schema.isPattern(/^env_[0-9a-z]{26}$/i)),
  /** A key of that environment: `dh_...`. */
  apiKey: Schema.RedactedFromValue(
    Schema.String.check(Schema.isPattern(/^dh_[A-Za-z0-9_-]{16,}$/)),
  ),
  /** Where Acme is served: `https://acme.<account>.workers.dev`. */
  acmeUrl: HttpsOrigin,
});
export type AcmeSettings = typeof AcmeSettings.Type;

/** The names the four are read under, in the shell that runs the bootstrap. */
export const names = {
  apiUrl: "ACME_API_URL",
  environmentId: "ACME_ENVIRONMENT_ID",
  apiKey: "ACME_API_KEY",
  acmeUrl: "ACME_URL",
} as const satisfies Record<keyof AcmeSettings, string>;

/** The settings from what was given, each origin without its trailing slash. */
export const decode = (given: Record<keyof AcmeSettings, string>) =>
  Result.map(Schema.decodeUnknownResult(AcmeSettings)(given), (settings) => ({
    ...settings,
    apiUrl: origin(settings.apiUrl),
    acmeUrl: origin(settings.acmeUrl),
  }));

/** The name the Slack webhook is read under, here and by Acme itself. */
export const slackName = "ACME_SLACK_WEBHOOK_URL";

/** Slack's host for incoming webhooks. */
const slackHost = "hooks.slack.com";

/**
 * An incoming webhook's path: `/services/`, then the workspace, the
 * channel's webhook and its secret, each a segment. Slack's host alone
 * names no channel, so it could deliver nothing.
 */
const webhookPath = /^\/services\/[^/]+\/[^/]+\/[^/]+$/;

/**
 * What is wrong with an incoming webhook's address, or `None` if it will
 * do: Slack's own, over `https`, with no user name or password, at an
 * incoming webhook's path, so a mistyped value cannot send Acme's posts
 * anywhere else, or nowhere. The reason never repeats the address.
 */
export const webhookUrlProblem = (
  name: string,
  text: string,
): Option.Option<string> => {
  if (!URL.canParse(text)) {
    return Option.some(
      `${name} is not an address. Give the channel's incoming webhook, which starts https://${slackHost}/services/.`,
    );
  }
  const url = new URL(text);
  if (url.username !== "" || url.password !== "") {
    return Option.some(`${name} must not carry a user name or password.`);
  }
  if (url.protocol !== "https:" || url.hostname !== slackHost) {
    return Option.some(
      `${name} must be a Slack incoming webhook, https://${slackHost}/services/...: the address is the channel's credential, and Acme's posts go nowhere else.`,
    );
  }
  if (!webhookPath.test(url.pathname)) {
    return Option.some(
      `${name} is not a whole incoming webhook: give the channel's, https://${slackHost}/services/ and three parts after it, as Slack shows it.`,
    );
  }
  return Option.none();
};

/**
 * The Slack webhook from what was given: `None` when unset or empty (no
 * Slack), or the reason it will not do.
 */
export const decodeSlack = (
  given: string | undefined,
): Result.Result<Option.Option<Redacted.Redacted<string>>, string> => {
  const text = given?.trim() ?? "";
  if (text === "") {
    return Result.succeed(Option.none());
  }
  const problem = webhookUrlProblem(slackName, text);
  return Option.isSome(problem)
    ? Result.fail(problem.value)
    : Result.succeed(Option.some(Redacted.make(text)));
};
