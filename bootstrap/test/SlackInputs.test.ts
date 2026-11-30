/**
 * The Slack inputs the bootstrap is given: none is no Slack; Slack's own
 * addresses are taken; anything else, a local stand-in included, and the
 * alerts webhook alone are refused, without repeating the address.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackInputs from "../src/SlackInputs.ts";

const hook = "https://hooks.slack.com/services/T000/B000/abcdef";
const alertsHook = "https://hooks.slack.com/services/T000/B111/ghijkl";

const values = (result: ReturnType<typeof SlackInputs.decode>) =>
  Result.map(result, ({ url, alertsUrl }) => [
    Option.map(url, Redacted.value),
    Option.map(alertsUrl, Redacted.value),
  ]);

describe("SlackInputs.decode", () => {
  test("none, or empty, is no Slack", () => {
    expect(
      values(SlackInputs.decode({ url: undefined, alertsUrl: undefined })),
    ).toEqual(Result.succeed([Option.none(), Option.none()]));
    expect(values(SlackInputs.decode({ url: " ", alertsUrl: "" }))).toEqual(
      Result.succeed([Option.none(), Option.none()]),
    );
  });

  test("takes Slack's own webhooks", () => {
    expect(
      values(SlackInputs.decode({ url: hook, alertsUrl: alertsHook })),
    ).toEqual(Result.succeed([Option.some(hook), Option.some(alertsHook)]));
    expect(
      values(SlackInputs.decode({ url: hook, alertsUrl: undefined })),
    ).toEqual(Result.succeed([Option.some(hook), Option.none()]));
  });

  test("refuses anything else, and the alerts webhook alone", () => {
    for (const given of [
      { url: "http://127.0.0.1:4567/services/x", alertsUrl: undefined },
      { url: "https://example.com/services/x", alertsUrl: undefined },
      { url: hook, alertsUrl: "https://example.com/services/x" },
      { url: undefined, alertsUrl: alertsHook },
    ]) {
      const result = SlackInputs.decode(given);
      expect(Result.isFailure(result)).toBe(true);
      const reason = Result.isFailure(result) ? result.failure : "";
      expect(reason).not.toContain("/services/x");
      expect(reason).not.toContain("B111");
    }
  });
});
