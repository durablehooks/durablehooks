/**
 * The deployment's Slack settings: no token is no Slack; a bot token is
 * taken, through Slack's own API; a token that is not a bot token is
 * refused with what to give instead; and the API's address may only be
 * this machine's. No reason repeats the token.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackSettings from "../src/SlackSettings.ts";

const token = "xoxb-1111-2222-abcdefghijkl";

const read = (
  values: { readonly token?: string; readonly apiUrl?: string } = {},
) =>
  SlackSettings.settingsOf({
    token: Option.map(Option.fromUndefinedOr(values.token), Redacted.make),
    apiUrl: Option.fromUndefinedOr(values.apiUrl),
  });

/** The settings in plain values, for comparing. */
const plain = (result: ReturnType<typeof read>) =>
  Result.map(result, (settings) =>
    Option.map(settings, (each) => ({
      token: Redacted.value(each.token),
      apiUrl: each.apiUrl.href,
    })),
  );

const reasonOf = (result: ReturnType<typeof read>) =>
  Result.isFailure(result) ? result.failure : "";

describe("SlackSettings.settingsOf", () => {
  test("no token, or an empty one, is no Slack", () => {
    expect(read()).toEqual(Result.succeed(Option.none()));
    expect(read({ token: " " })).toEqual(Result.succeed(Option.none()));
  });

  test("a bot token is taken, trimmed, through Slack's own API", () => {
    expect(plain(read({ token: ` ${token} ` }))).toEqual(
      Result.succeed(Option.some({ token, apiUrl: "https://slack.com/api/" })),
    );
  });

  test("a token that is not a bot token is refused, with what to give, and not repeated", () => {
    for (const [given, says] of [
      ["xoxp-1111-2222-secretsecret", "user token"],
      ["xapp-1-A111-secretsecret", "app-level token"],
      ["secretsecret", "not a bot token"],
      ["xoxb-", "not a bot token"],
      ["xoxb-1111 secretsecret", "no spaces"],
    ] as const) {
      const reason = reasonOf(read({ token: given }));
      expect(reason).toContain(says);
      expect(reason).toContain("DURABLEHOOKS_SLACK_BOT_TOKEN");
      expect(reason).not.toContain("secretsecret");
    }
    expect(reasonOf(read({ token: "xoxp-1" }))).toContain("xoxb-");
  });

  test("the API may be a stand-in on this machine, and nowhere else", () => {
    for (const [apiUrl, expected] of [
      ["http://127.0.0.1:4567/api/", "http://127.0.0.1:4567/api/"],
      ["http://localhost:4567/api", "http://localhost:4567/api/"],
      ["http://127.0.0.1:4567", "http://127.0.0.1:4567/"],
    ] as const) {
      expect(
        Result.map(
          plain(read({ token, apiUrl })),
          Option.map((settings) => settings.apiUrl),
        ),
      ).toEqual(Result.succeed(Option.some(expected)));
    }
    for (const apiUrl of [
      "https://slack.example/api/",
      "https://slack.com.evil.example/api/",
      "http://user:pass@127.0.0.1:4567/api/",
      "ftp://127.0.0.1/api/",
      "not an address",
    ]) {
      expect(reasonOf(read({ token, apiUrl }))).toContain(
        "DURABLEHOOKS_SLACK_API_URL may only be a stand-in",
      );
    }
  });
});

describe("SlackSettings.tokenProblem", () => {
  test("is what the bootstrap asks: the same rule, from a plain value", () => {
    expect(SlackSettings.tokenProblem("TOKEN", token)).toEqual(Option.none());
    expect(
      Option.isSome(SlackSettings.tokenProblem("TOKEN", "xoxp-1111-secret")),
    ).toBe(true);
  });
});
