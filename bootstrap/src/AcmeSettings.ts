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
 * tells what it finds (`acme/README.md`, "Slack"). Given, it is checked by
 * the notifier's own rule, without its exception for this machine, and
 * never repeated in a message: the address is the channel's credential.
 */
import { webhookUrlProblem } from "@durablehooks/slack/SlackSettings";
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
  const problem = webhookUrlProblem(slackName, text, { local: false });
  return Option.isSome(problem)
    ? Result.fail(problem.value)
    : Result.succeed(Option.some(Redacted.make(text)));
};
