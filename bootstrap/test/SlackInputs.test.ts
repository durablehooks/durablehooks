/**
 * The Slack input the bootstrap is given: none is no Slack; a bot token is
 * taken; a token that is not a bot token is refused, without repeating it.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackInputs from "../src/SlackInputs.ts";

const token = "xoxb-1111-2222-secrettoken";

const value = (result: ReturnType<typeof SlackInputs.decode>) =>
  Result.map(result, ({ token }) => Option.map(token, Redacted.value));

describe("SlackInputs.decode", () => {
  test("none, or empty, is no Slack", () => {
    expect(value(SlackInputs.decode({ token: undefined }))).toEqual(
      Result.succeed(Option.none()),
    );
    expect(value(SlackInputs.decode({ token: " " }))).toEqual(
      Result.succeed(Option.none()),
    );
  });

  test("takes the bot token", () => {
    expect(value(SlackInputs.decode({ token: ` ${token} ` }))).toEqual(
      Result.succeed(Option.some(token)),
    );
  });

  test("refuses anything else, without repeating the token", () => {
    for (const given of [
      "xoxp-1111-secrettoken",
      "xapp-1-secrettoken",
      "secrettoken",
      "xoxb-1111 secrettoken",
    ]) {
      const result = SlackInputs.decode({ token: given });
      expect(Result.isFailure(result)).toBe(true);
      const reason = Result.isFailure(result) ? result.failure : "";
      expect(reason).toContain(SlackInputs.tokenName);
      expect(reason).not.toContain("secrettoken");
    }
  });
});
