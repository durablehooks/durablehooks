/**
 * How a choice of Slack channels is recorded in the operator log (one
 * target, whatever was chosen, labelled with the names), and how Slack's
 * failures reach the control plane: kind and code, never the token, and a
 * sentence that says to reinstall an app without the read scopes.
 */
import { describe, expect, test } from "bun:test";
import {
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import { ChosenChannel } from "@durablehooks/notices/domain/SlackChannels";
import * as SlackSettingsView from "../src/SlackSettingsView.ts";

const growth = new ChosenChannel({ id: "C0GROWTH01", name: "growth" });
const alerts = new ChosenChannel({ id: "G0ALERTS01", name: "alerts" });

describe("SlackSettingsView", () => {
  test("a choice is one target, labelled with the names chosen", () => {
    expect(String(SlackSettingsView.choiceAction)).toBe("slack.channels");
    expect(
      SlackSettingsView.choiceTarget({
        revision: 7,
        growth,
        alerts,
        usage: null,
        deploys: null,
      }),
    ).toEqual({
      kind: "slack",
      id: "channels",
      label: "v7 #growth, alerts to #alerts, usage there too, deploys off",
    });
    expect(
      SlackSettingsView.choiceTarget({
        revision: 7,
        growth,
        alerts: null,
        usage: null,
        deploys: null,
      }).id,
    ).toBe("channels");
  });

  test("Slack's failures are a kind and a code, and a sentence", () => {
    const busy = SlackSettingsView.problemOf(
      new SlackUnavailable({
        status: 429,
        retryAfterSeconds: 30,
        reason: "ratelimited",
      }),
    );
    const scopes = SlackSettingsView.problemOf(
      new SlackRejected({ status: 200, reason: "missing_scope" }),
    );
    const revoked = SlackSettingsView.problemOf(
      new SlackRejected({ status: 200, reason: "token_revoked" }),
    );

    expect([busy, scopes, revoked]).toEqual([
      { kind: "unreachable", code: "ratelimited" },
      { kind: "refused", code: "missing_scope" },
      { kind: "refused", code: "token_revoked" },
    ]);
    expect(SlackSettingsView.problemWords(scopes)).toContain("Reinstall");
    expect(SlackSettingsView.problemWords(revoked)).toContain("bot token");
    expect(SlackSettingsView.problemWords(busy)).toContain("Try again");
  });
});
