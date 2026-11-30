/**
 * The deployment's Slack settings: neither is no Slack; the webhook for
 * everything alone posts alerts there too; the alerts webhook alone is
 * refused; and an address that is not Slack's is refused, except plain
 * `http` to this machine when that is allowed. No reason repeats the
 * address.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackSettings from "../src/SlackSettings.ts";

const hook = "https://hooks.slack.com/services/T000/B000/abcdef";
const alertsHook = "https://hooks.slack.com/services/T000/B111/ghijkl";

const read = (url?: string, alertsUrl?: string) =>
  SlackSettings.settingsOf({
    url: Option.map(Option.fromUndefinedOr(url), Redacted.make),
    alertsUrl: Option.map(Option.fromUndefinedOr(alertsUrl), Redacted.make),
  });

const urls = (result: ReturnType<typeof read>) =>
  Result.map(result, (settings) =>
    Option.map(settings, ({ growth, alerts }) => [
      Redacted.value(growth).href,
      Redacted.value(alerts).href,
    ]),
  );

describe("SlackSettings.settingsOf", () => {
  test("neither, or both empty, is no Slack", () => {
    expect(read()).toEqual(Result.succeed(Option.none()));
    expect(read("", " ")).toEqual(Result.succeed(Option.none()));
  });

  test("the webhook for everything alone takes alerts too", () => {
    expect(urls(read(hook))).toEqual(Result.succeed(Option.some([hook, hook])));
    expect(urls(read(hook, ""))).toEqual(
      Result.succeed(Option.some([hook, hook])),
    );
  });

  test("alerts go to their own webhook when it is given", () => {
    expect(urls(read(hook, alertsHook))).toEqual(
      Result.succeed(Option.some([hook, alertsHook])),
    );
  });

  test("the alerts webhook alone is refused", () => {
    const result = read(undefined, alertsHook);
    expect(Result.isFailure(result)).toBe(true);
    expect(Result.isFailure(result) && result.failure).toContain(
      "DURABLEHOOKS_SLACK_ALERTS_WEBHOOK_URL is set and DURABLEHOOKS_SLACK_WEBHOOK_URL is not",
    );
  });

  test("an address that is not Slack's is refused, and not repeated", () => {
    for (const [url, alerts] of [
      ["http://hooks.slack.com/services/T/B/x", undefined],
      ["https://hooks.slack.com.evil.example/services/T/B/x", undefined],
      ["https://user:pass@hooks.slack.com/services/T/B/x", undefined],
      ["not an address", undefined],
      [hook, "https://example.com/services/T/B/x"],
    ] as const) {
      const result = read(url, alerts);
      expect(Result.isFailure(result)).toBe(true);
      const reason = Result.isFailure(result) ? result.failure : "";
      expect(reason).not.toContain("/services/T/B/x");
      expect(reason).not.toContain("evil");
    }
  });

  test("plain http to this machine is let through, for the tests", () => {
    for (const url of [
      "http://127.0.0.1:4567/hooks/growth",
      "http://localhost:4567/hooks/growth",
    ]) {
      expect(Result.isSuccess(read(url))).toBe(true);
    }
  });
});

describe("SlackSettings.webhookUrlProblem", () => {
  test("without the local exception, only Slack's own address will do", () => {
    expect(
      SlackSettings.webhookUrlProblem("X", hook, { local: false }),
    ).toEqual(Option.none());
    expect(
      Option.isSome(
        SlackSettings.webhookUrlProblem("X", "http://127.0.0.1:4567/x", {
          local: false,
        }),
      ),
    ).toBe(true);
  });
});
