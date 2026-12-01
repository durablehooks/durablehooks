/**
 * The deployment's Slack settings: neither token nor channel is no Slack;
 * the channel for everything alone takes alerts too; the token without a
 * channel, a channel without the token, and the alerts channel alone are
 * refused; a token that is not a bot token, and a channel given by name,
 * are refused with what to give instead; and the API's address may only be
 * this machine's. No reason repeats the token.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackSettings from "../src/SlackSettings.ts";

const token = "xoxb-1111-2222-abcdefghijkl";
const growth = "C0GROWTH01";
const alerts = "C0ALERTS01";

const read = (
  values: {
    readonly token?: string;
    readonly channel?: string;
    readonly alertsChannel?: string;
    readonly apiUrl?: string;
  } = {},
) =>
  SlackSettings.settingsOf({
    token: Option.map(Option.fromUndefinedOr(values.token), Redacted.make),
    channel: Option.fromUndefinedOr(values.channel),
    alertsChannel: Option.fromUndefinedOr(values.alertsChannel),
    apiUrl: Option.fromUndefinedOr(values.apiUrl),
  });

/** The settings in plain values, for comparing. */
const plain = (result: ReturnType<typeof read>) =>
  Result.map(result, (settings) =>
    Option.map(settings, (each) => ({
      token: Redacted.value(each.token),
      apiUrl: each.apiUrl.href,
      growth: each.growth,
      alerts: each.alerts,
    })),
  );

const reasonOf = (result: ReturnType<typeof read>) =>
  Result.isFailure(result) ? result.failure : "";

describe("SlackSettings.settingsOf", () => {
  test("neither, or all empty, is no Slack", () => {
    expect(read()).toEqual(Result.succeed(Option.none()));
    expect(read({ token: "", channel: " ", alertsChannel: "" })).toEqual(
      Result.succeed(Option.none()),
    );
  });

  test("the channel for everything alone takes alerts too, through Slack's own API", () => {
    expect(plain(read({ token, channel: growth }))).toEqual(
      Result.succeed(
        Option.some({
          token,
          apiUrl: "https://slack.com/api/",
          growth,
          alerts: growth,
        }),
      ),
    );
  });

  test("alerts go to their own channel when it is given", () => {
    const settings = plain(
      read({ token: ` ${token} `, channel: growth, alertsChannel: alerts }),
    );
    expect(
      Result.map(
        settings,
        Option.map(({ growth, alerts }) => [growth, alerts]),
      ),
    ).toEqual(Result.succeed(Option.some([growth, alerts])));
  });

  test("the token, a channel or the alerts channel alone is refused", () => {
    expect(reasonOf(read({ token }))).toContain(
      "DURABLEHOOKS_SLACK_BOT_TOKEN is set and DURABLEHOOKS_SLACK_CHANNEL is not",
    );
    expect(reasonOf(read({ channel: growth }))).toContain(
      "DURABLEHOOKS_SLACK_CHANNEL is set and DURABLEHOOKS_SLACK_BOT_TOKEN is not",
    );
    expect(reasonOf(read({ alertsChannel: alerts }))).toContain(
      "DURABLEHOOKS_SLACK_ALERTS_CHANNEL is set",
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
      const reason = reasonOf(read({ token: given, channel: growth }));
      expect(reason).toContain(says);
      expect(reason).toContain("DURABLEHOOKS_SLACK_BOT_TOKEN");
      expect(reason).not.toContain("secretsecret");
    }
    expect(reasonOf(read({ token: "xoxp-1", channel: growth }))).toContain(
      "xoxb-",
    );
  });

  test("a channel given by name is refused, with where to find its ID", () => {
    const reason = reasonOf(read({ token, channel: "#growth" }));
    expect(reason).toContain("DURABLEHOOKS_SLACK_CHANNEL is a channel's name");
    expect(reason).toContain("channel's details");
    for (const channel of ["growth", "c0growth01", "D0DIRECT01", "C0"]) {
      expect(reasonOf(read({ token, channel }))).toContain(
        "is not a channel's ID",
      );
    }
    expect(
      reasonOf(read({ token, channel: growth, alertsChannel: "#alerts" })),
    ).toContain("DURABLEHOOKS_SLACK_ALERTS_CHANNEL is a channel's name");
  });

  test("an old private channel's ID will do", () => {
    expect(Result.isSuccess(read({ token, channel: "G0PRIVATE1" }))).toBe(true);
  });

  test("the API may be a stand-in on this machine, and nowhere else", () => {
    for (const [apiUrl, expected] of [
      ["http://127.0.0.1:4567/api/", "http://127.0.0.1:4567/api/"],
      ["http://localhost:4567/api", "http://localhost:4567/api/"],
      ["http://127.0.0.1:4567", "http://127.0.0.1:4567/"],
    ] as const) {
      expect(
        Result.map(
          plain(read({ token, channel: growth, apiUrl })),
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
      expect(reasonOf(read({ token, channel: growth, apiUrl }))).toContain(
        "DURABLEHOOKS_SLACK_API_URL may only be a stand-in",
      );
    }
  });
});

describe("SlackSettings.problemOf", () => {
  test("is what the bootstrap asks: the same rules, from plain values", () => {
    const some = Option.some;
    expect(
      SlackSettings.problemOf({
        token: some(token),
        channel: some(growth),
        alertsChannel: Option.none(),
      }),
    ).toEqual(Option.none());
    expect(
      Option.isSome(
        SlackSettings.problemOf({
          token: some(token),
          channel: Option.none(),
          alertsChannel: Option.none(),
        }),
      ),
    ).toBe(true);
  });
});
