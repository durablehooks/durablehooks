/**
 * The Slack inputs the bootstrap is given: none is no Slack; the bot
 * token and the channels' IDs are taken; a token alone, a channel alone,
 * the alerts channel alone, a token that is not a bot token and a channel
 * given by name are refused, without repeating the token.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as SlackInputs from "../src/SlackInputs.ts";

const token = "xoxb-1111-2222-secrettoken";
const growth = "C0GROWTH01";
const alerts = "C0ALERTS01";

const decode = (
  values: {
    readonly token?: string;
    readonly channel?: string;
    readonly alertsChannel?: string;
  } = {},
) =>
  SlackInputs.decode({
    token: values.token,
    channel: values.channel,
    alertsChannel: values.alertsChannel,
  });

const values = (result: ReturnType<typeof SlackInputs.decode>) =>
  Result.map(result, ({ token, channel, alertsChannel }) => [
    Option.map(token, Redacted.value),
    channel,
    alertsChannel,
  ]);

describe("SlackInputs.decode", () => {
  test("none, or empty, is no Slack", () => {
    expect(values(decode())).toEqual(
      Result.succeed([Option.none(), Option.none(), Option.none()]),
    );
    expect(
      values(decode({ token: " ", channel: "", alertsChannel: "" })),
    ).toEqual(Result.succeed([Option.none(), Option.none(), Option.none()]));
  });

  test("takes the bot token and the channels' IDs", () => {
    expect(
      values(
        decode({ token: ` ${token} `, channel: growth, alertsChannel: alerts }),
      ),
    ).toEqual(
      Result.succeed([
        Option.some(token),
        Option.some(growth),
        Option.some(alerts),
      ]),
    );
    expect(values(decode({ token, channel: growth }))).toEqual(
      Result.succeed([Option.some(token), Option.some(growth), Option.none()]),
    );
  });

  test("refuses anything else, without repeating the token", () => {
    for (const given of [
      { token },
      { channel: growth },
      { alertsChannel: alerts },
      { token: "xoxp-1111-secrettoken", channel: growth },
      { token: "xapp-1-secrettoken", channel: growth },
      { token, channel: "#growth" },
      { token, channel: growth, alertsChannel: "alerts" },
    ]) {
      const result = decode(given);
      expect(Result.isFailure(result)).toBe(true);
      const reason = Result.isFailure(result) ? result.failure : "";
      expect(reason).not.toContain("secrettoken");
    }
  });
});
