/**
 * The alerts context's pure rules: which webhook addresses are taken and
 * how one is shown, when a destination may be told an issue opened, and
 * what an alert says, by mail and to a webhook, and what it never says.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Redacted, Result } from "effect";
import type { Alert, AlertIssue } from "../src/domain/Alert.ts";
import { AlertSettings } from "../src/domain/AlertSettings.ts";
import * as RateRule from "../src/domain/RateRule.ts";
import * as WebhookUrl from "../src/domain/WebhookUrl.ts";
import * as Wording from "../src/domain/Wording.ts";
import { links } from "../src/application/AlertDelivery.ts";
import { Option } from "effect";

const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
const minutes = (n: number) => DateTime.add(at, { minutes: n });

describe("WebhookUrl.read", () => {
  const slack =
    "https://hooks.slack.com/services/T0000000/B0000000/abcdefghijklmnopWXYZ";

  test("takes an https address, shown as its host and last four", () => {
    const read = WebhookUrl.read(Redacted.make(`  ${slack} `));
    expect(Result.isSuccess(read)).toBe(true);
    if (Result.isSuccess(read)) {
      expect(read.success.shown).toEqual({
        host: "hooks.slack.com",
        lastFour: "WXYZ",
      });
      expect(Redacted.value(read.success.url)).toBe(slack);
    }
  });

  test.each([
    ["", "Give the address"],
    ["hooks.slack.com/services/x", "not an address"],
    ["ftp://example.com/x", "must start https://"],
    ["https://name:secret@example.com/hook", "name or a password"],
    [`https://example.com/${"a".repeat(2100)}`, "longer than"],
  ])("refuses %p, never quoting it", (given, says) => {
    const read = WebhookUrl.read(Redacted.make(given));
    expect(Result.isFailure(read)).toBe(true);
    if (Result.isFailure(read)) {
      expect(read.failure.reason).toContain(says);
      if (given !== "") {
        expect(read.failure.reason).not.toContain(given);
      }
    }
  });
});

describe("RateRule", () => {
  test("tells at once with no alert before, or after the window", () => {
    expect(RateRule.tellsAt(null, at)).toBe(true);
    expect(RateRule.tellsAt(at, minutes(15))).toBe(true);
    expect(RateRule.tellsAt(at, minutes(16))).toBe(true);
  });

  test("holds within the window", () => {
    expect(RateRule.tellsAt(at, at)).toBe(false);
    expect(RateRule.tellsAt(at, minutes(14))).toBe(false);
    expect(DateTime.formatIso(RateRule.windowEnds(at))).toBe(
      "2026-12-01T12:15:00.000Z",
    );
  });

  test("wakes for the earliest window to end", () => {
    expect(RateRule.nextWake([])).toBeNull();
    expect(RateRule.nextWake([minutes(9), minutes(3), minutes(7)])).toEqual(
      minutes(3),
    );
  });
});

describe("AlertSettings", () => {
  test("channels are what was chosen", () => {
    expect(AlertSettings.none.channels).toEqual([]);
    expect(
      new AlertSettings({
        mail: true,
        webhook: {
          host: "hooks.slack.com",
          lastFour: "WXYZ",
          setAt: at,
          setBy: "usr_1",
        },
      }).channels,
    ).toEqual(["mail", "webhook"]);
  });
});

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const issue = (kind: string, more: Partial<AlertIssue> = {}): AlertIssue => ({
  issueId: "iss_01JDK3V8Q2Z5X7W9B4N6M0R1T1",
  destination: "billing",
  kind,
  attemptsFailed: 3,
  deliveriesAffected: 2,
  startedAt: at,
  ...more,
});

const context: Wording.Context = {
  environment: "production",
  workspace: "Acme",
  ...links(Option.some("https://durablehooks.test"), environmentId),
};

describe("Wording", () => {
  test.each([
    ["503", "503 Service Unavailable"],
    ["404", "404 Not Found"],
    ["599", "599"],
    ["timeout", "Timed out"],
    ["unreachable", "Could not connect"],
  ])("says %p as the dashboard does: %p", (kind, words) => {
    expect(Wording.kindWords(kind)).toBe(words);
  });

  test("an opening, to a webhook, in Slack's shape", () => {
    const body = Wording.webhook(
      { _tag: "Opened", issues: [issue("503")] },
      context,
    );
    expect(body.text).toBe(
      [
        "billing is failing: 503 Service Unavailable",
        "production · since 2026-12-01 12:00 UTC · 2 deliveries · 3 failed attempts",
        `View issue: https://durablehooks.test/app/env/${environmentId}/issues?issue=iss_01JDK3V8Q2Z5X7W9B4N6M0R1T1`,
      ].join("\n"),
    );
    expect(body.blocks[0]).toEqual({
      type: "section",
      text: {
        type: "mrkdwn",
        text: "*billing is failing: 503 Service Unavailable*\nproduction · since 2026-12-01 12:00 UTC · 2 deliveries · 3 failed attempts",
      },
    });
    expect(body.blocks[1]).toEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `<https://durablehooks.test/app/env/${environmentId}/issues?issue=iss_01JDK3V8Q2Z5X7W9B4N6M0R1T1|View issue>`,
        },
      ],
    });
  });

  test("several held issues of one destination, told together", () => {
    const body = Wording.webhook(
      {
        _tag: "Opened",
        issues: [
          issue("503"),
          issue("timeout", { attemptsFailed: 1, deliveriesAffected: 1 }),
        ],
      },
      context,
    );
    expect(body.text.split("\n").slice(0, 4)).toEqual([
      "billing is failing: 503 Service Unavailable and Timed out",
      "production",
      "503 Service Unavailable · since 2026-12-01 12:00 UTC · 2 deliveries · 3 failed attempts",
      "Timed out · since 2026-12-01 12:00 UTC · 1 delivery · 1 failed attempt",
    ]);
  });

  test("a resolution, on its own and by hand", () => {
    const resolved = (byHand: boolean): Alert => ({
      _tag: "Resolved",
      issue: issue("timeout"),
      resolvedAt: minutes(40),
      byHand,
    });
    expect(Wording.webhook(resolved(false), context).text).toContain(
      "billing is resolved: Timed out\nproduction · started 2026-12-01 12:00 UTC · resolved 2026-12-01 12:40 UTC by a delivery · 2 deliveries · 3 failed attempts",
    );
    expect(Wording.webhook(resolved(true), context).text).toContain(
      "resolved 2026-12-01 12:40 UTC by hand",
    );
  });

  test("a test links to the alert settings", () => {
    const body = Wording.webhook({ _tag: "Test" }, context);
    expect(body.text.split("\n")[0]).toBe("Test alert for production");
    expect(body.text).toContain(
      `Alert settings: https://durablehooks.test/app/env/${environmentId}/settings?section=alerts`,
    );
  });

  test("a name can neither make a link nor mention anyone", () => {
    const body = Wording.webhook(
      {
        _tag: "Opened",
        issues: [issue("503", { destination: "<!here|x> & co" })],
      },
      { ...context, environment: "prod\nuction" },
    );
    const block = body.blocks[0];
    expect(block?.type === "section" ? block.text.text : "").toContain(
      "&lt;!here|x&gt; &amp; co is failing: 503 Service Unavailable*\nprod uction · ",
    );
  });

  test("a mail names its address in its first line, with a space either side", () => {
    const mail = Wording.mail(
      { _tag: "Opened", issues: [issue("503")] },
      context,
      "ada@example.test",
    );
    expect(mail.subject).toBe(
      "billing is failing: 503 Service Unavailable (production)",
    );
    expect(mail.text.split("\n")[0]).toBe(
      "Sent to ada@example.test as a member of Acme.",
    );
    expect(mail.text).toContain(
      `\nView issue: https://durablehooks.test/app/env/${environmentId}/issues?issue=iss_01JDK3V8Q2Z5X7W9B4N6M0R1T1\n`,
    );
    expect(mail.text).toContain(
      `\nManage alerts: https://durablehooks.test/app/env/${environmentId}/settings?section=alerts\n`,
    );
    expect(mail.html).toContain(
      "<strong>billing is failing: 503 Service Unavailable</strong>",
    );
    expect(mail.html).not.toContain("<script");
  });

  test("with no dashboard address, it links nowhere", () => {
    const body = Wording.webhook(
      { _tag: "Opened", issues: [issue("503")] },
      { ...context, ...links(Option.none(), environmentId) },
    );
    expect(body.blocks).toHaveLength(1);
    expect(body.text).not.toContain("View issue");
  });
});
