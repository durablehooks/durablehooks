/**
 * What `dh alerts` decides without the API: what `set` changes (asked
 * nothing, it says how), that the webhook's address is read from standard
 * input or asked for and never given as a value, and how the settings are
 * told to a person: mail and whether it is offered, the webhook by its
 * host and last four, never its address.
 */
import { describe, expect, test } from "bun:test";
import { AlertsView } from "@durablehooks/api/Alerts";
import { DateTime, Option, Result } from "effect";
import * as AlertsFormat from "../src/AlertsFormat.ts";

describe("AlertsFormat.changeOf", () => {
  test("mail, the webhook, or both", () => {
    expect(
      AlertsFormat.changeOf({ mail: Option.some("on"), webhookUrl: false }),
    ).toEqual(Result.succeed({ mail: true, webhook: false }));
    expect(
      AlertsFormat.changeOf({ mail: Option.some("off"), webhookUrl: true }),
    ).toEqual(Result.succeed({ mail: false, webhook: true }));
    expect(
      AlertsFormat.changeOf({ mail: Option.none(), webhookUrl: true }),
    ).toEqual(Result.succeed({ mail: undefined, webhook: true }));
  });

  test("asked nothing, says what it can change", () => {
    const asked = AlertsFormat.changeOf({
      mail: Option.none(),
      webhookUrl: false,
    });
    expect(Result.isFailure(asked)).toBe(true);
    if (Result.isFailure(asked)) {
      expect(asked.failure.message).toContain("--mail on");
      expect(asked.failure.message).toContain("--webhook-url");
    }
  });

  test("--from-env alone is refused: it says where the URL is, not to set it", () => {
    const alone = AlertsFormat.changeOf({
      mail: Option.none(),
      webhookUrl: false,
      fromEnv: Option.some("SLACK_WEBHOOK_URL"),
    });
    expect(Result.isFailure(alone)).toBe(true);
  });
});

describe("AlertsFormat.webhookFrom", () => {
  test("piped in, it is read from standard input; at a terminal, asked for", () => {
    expect(AlertsFormat.webhookFrom(false)).toEqual({ _tag: "Stdin" });
    expect(AlertsFormat.webhookFrom(true)).toEqual({
      _tag: "Prompt",
      message: "Webhook URL to post alerts to",
    });
  });

  test("named with --from-env, it is read from that variable", () => {
    expect(
      AlertsFormat.webhookFrom(true, Option.some("SLACK_WEBHOOK_URL")),
    ).toEqual({ _tag: "Variable", name: "SLACK_WEBHOOK_URL" });
  });
});

const view = (overrides: Partial<AlertsView> = {}) =>
  new AlertsView({
    mail: false,
    mailOffered: "yes",
    webhook: null,
    ...overrides,
  });

describe("AlertsFormat.lines", () => {
  test("nobody told", () => {
    expect(AlertsFormat.lines(view())).toBe(
      "Mail     off\nWebhook  No webhook",
    );
  });

  test("mail on, and the webhook by its host and last four", () => {
    expect(
      AlertsFormat.lines(
        view({
          mail: true,
          webhook: {
            host: "hooks.slack.com",
            lastFour: "WXYZ",
            setAt: DateTime.makeUnsafe("2026-12-01T12:00:00Z"),
            setBy: "user_ada",
          },
        }),
      ),
    ).toBe(
      "Mail     on: the workspace's members are mailed\nWebhook  hooks.slack.com, ending WXYZ, set 2026-12-01T12:00:00.000Z by user_ada",
    );
  });

  test("says why mail is not offered", () => {
    expect(AlertsFormat.lines(view({ mailOffered: "mail-off" }))).toContain(
      "Mail     off (this deployment sends no mail)",
    );
    expect(AlertsFormat.lines(view({ mailOffered: "sign-in-off" }))).toContain(
      "there are no members to mail",
    );
  });
});

describe("AlertsFormat.testLine", () => {
  test("names each channel it was handed to", () => {
    expect(AlertsFormat.testLine(["mail", "webhook"])).toBe(
      "A test alert is on its way by mail to the workspace's members and to the webhook.",
    );
    expect(AlertsFormat.testLine(["webhook"])).toBe(
      "A test alert is on its way to the webhook.",
    );
  });
});
