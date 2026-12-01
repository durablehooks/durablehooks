/**
 * What Acme says in Slack, word for word: the canary's own sentences,
 * scenario names, counts and times, with Slack's markup escaped, and
 * nothing else.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import {
  escape,
  maxLength,
  nameLength,
  sentenceLength,
  span,
  textOf,
  within,
} from "../src/domain/Notice.ts";
import * as Troubles from "../src/domain/Troubles.ts";
import { at } from "./support.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

describe("textOf", () => {
  test("wrong events: how many, by scenario, its sentence and its findings, and when", () => {
    expect(
      textOf({
        _tag: "Wrong",
        at: minutes(4),
        sentFrom: minutes(-2),
        sentUntil: minutes(1),
        alsoCounted: 4,
        scenarios: [
          {
            scenario: "retry",
            expects:
              "Retried after each documented wait, delivered on the third attempt.",
            count: 2,
            first: true,
            findings: [
              { finding: "Attempt 2 (retry): never arrived.", count: 2 },
            ],
            moreFindings: 0,
          },
          {
            scenario: "steady",
            expects:
              "Delivered on its first attempt, within seconds of being sent.",
            count: 1,
            first: false,
            findings: [
              {
                finding: "Intact (steady): attempt 1: the body changed.",
                count: 1,
              },
            ],
            moreFindings: 2,
          },
        ],
      }).text,
    ).toBe(
      [
        "*Acme: 3 events came out wrong*, checked by 2026-12-01 12:04 UTC (sent 2026-12-01 11:58 UTC to 12:01 UTC)",
        "• *retry*, 2 events. It expects: Retried after each documented wait, delivered on the third attempt.",
        "    – Attempt 2 (retry): never arrived. (2)",
        "• *steady*, 1 event, a new finding. It expects: Delivered on its first attempt, within seconds of being sent.",
        "    – Intact (steady): attempt 1: the body changed. (1)",
        "    – and 2 other findings",
        "And 4 more wrong events of scenarios already said to be wrong.",
        "Each is on the control plane's Canary tab.",
      ].join("\n"),
    );
  });

  test("a part of the service down, and back", () => {
    expect(
      textOf({
        _tag: "Down",
        parts: [
          {
            _tag: "Down",
            part: "ingest",
            since: noon,
            times: 3,
            detail: "no answer ×6",
          },
        ],
      }).text,
    ).toBe(
      [
        "*Acme cannot reach the service*",
        "• ingest: every call failed, 3 times in a row since 2026-12-01 12:00 UTC (last: no answer ×6)",
      ].join("\n"),
    );
    expect(
      textOf({
        _tag: "Back",
        parts: [
          { _tag: "Back", part: "ingest", since: noon, at: minutes(19) },
          { _tag: "Back", part: "api", since: null, at: minutes(19) },
        ],
      }).text,
    ).toBe(
      [
        "*Acme reaches the service again*",
        "• ingest: at 2026-12-01 12:19 UTC, after 19 minutes (from 2026-12-01 12:00 UTC)",
        "• the API: at 2026-12-01 12:19 UTC",
      ].join("\n"),
    );
  });

  test("a scenario right again, and several", () => {
    const steady = {
      scenario: "steady",
      since: noon,
      lastWrongAt: minutes(3),
      wrongs: 12,
    };
    expect(
      textOf({ _tag: "Recovered", at: minutes(64), scenarios: [steady] }).text,
    ).toBe(
      [
        "*Acme: steady is right again*, at 2026-12-01 13:04 UTC",
        "• steady: none of its events has come out wrong since 2026-12-01 12:03 UTC, and at least one event sent since came out right; 12 events came out wrong from 2026-12-01 12:00 UTC",
      ].join("\n"),
    );
    expect(
      textOf({
        _tag: "Recovered",
        at: minutes(64),
        scenarios: [steady, { ...steady, scenario: "retry", wrongs: 1 }],
      }).text.split("\n")[0],
    ).toBe("*Acme: 2 scenarios are right again*, at 2026-12-01 13:04 UTC");
  });

  test("Slack's markup in a sentence is escaped", () => {
    expect(escape("<a> & <b>")).toBe("&lt;a&gt; &amp; &lt;b&gt;");
    const text = textOf({
      _tag: "Wrong",
      at: noon,
      sentFrom: noon,
      sentUntil: noon,
      alsoCounted: 0,
      scenarios: [
        {
          scenario: "steady",
          expects: "x",
          count: 1,
          first: true,
          findings: [{ finding: "ingest said <!channel>", count: 1 }],
          moreFindings: 0,
        },
      ],
    }).text;
    expect(text).toContain("ingest said &lt;!channel&gt;");
    expect(text).toContain("(sent 2026-12-01 12:00 UTC)");
  });

  test("a text not written here is held to its length, escaped, never cut inside an escape", () => {
    expect(within("short & sweet", 20)).toBe("short &amp; sweet");
    const held = within("a<b".repeat(50), 20);
    expect(held.length).toBeLessThanOrEqual(20);
    expect(held.endsWith("…")).toBe(true);
    expect(held).toBe("a&lt;ba&lt;ba&lt;ba…");
  });

  test("one scenario's part, as long as it can be, always fits in a message", () => {
    const long = "&".repeat(1000);
    const text = textOf({
      _tag: "Wrong",
      at: noon,
      sentFrom: minutes(-1440),
      sentUntil: noon,
      alsoCounted: 999_999,
      scenarios: [
        {
          scenario: long,
          expects: long,
          count: 999_999,
          first: false,
          findings: Array.from({ length: Troubles.findingsListed }, () => ({
            finding: long,
            count: 999_999,
          })),
          moreFindings: Troubles.findingsKept,
        },
      ],
    }).text;
    expect(text.length).toBeLessThanOrEqual(maxLength);
    expect(text).toContain(
      `*${"&amp;".repeat(Math.floor((nameLength - 1) / 5))}…*`,
    );
    expect(text).toContain(
      `It expects: ${"&amp;".repeat(Math.floor((sentenceLength - 1) / 5))}…`,
    );
  });

  test("a span in minutes, or hours and minutes", () => {
    expect(span(noon, minutes(1))).toBe("1 minute");
    expect(span(noon, minutes(119))).toBe("119 minutes");
    expect(span(noon, minutes(120))).toBe("2 hours");
    expect(span(noon, minutes(185))).toBe("3 hours 5 minutes");
  });
});
