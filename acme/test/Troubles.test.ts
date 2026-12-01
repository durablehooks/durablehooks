/**
 * When a scenario's wrong events are said: its first ones, and later ones
 * only with a finding new to its trouble, numbers aside; the rest are
 * counted. And when it has recovered: an hour with nothing wrong, and an
 * event sent since come out right.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import * as Troubles from "../src/domain/Troubles.ts";
import { at } from "./support.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

const wrong = (
  scenario: string,
  finding: string | null,
  sentMinute = 0,
  n = 0,
): Troubles.WrongEvent => ({
  id: `${sentMinute}-${scenario}-${n}`,
  scenario,
  finding,
  sentAt: minutes(sentMinute),
});

const expects = (scenario: string) => `${scenario} is delivered.`;

describe("tellWrong", () => {
  test("a scenario's first wrong events are said, with their findings, counted", () => {
    const told = Troubles.tellWrong(
      [
        wrong("retry", "Attempt 2 (retry): never arrived.", 0, 0),
        wrong("retry", "Attempt 2 (retry): never arrived.", 1, 0),
        wrong("steady", "Intact (steady): attempt 1: the body changed.", 1, 1),
      ],
      new Map(),
      expects,
      minutes(5),
    );
    expect(told.say).toEqual({
      _tag: "Wrong",
      at: minutes(5),
      sentFrom: minutes(0),
      sentUntil: minutes(1),
      alsoCounted: 0,
      scenarios: [
        {
          scenario: "retry",
          expects: "retry is delivered.",
          count: 2,
          first: true,
          findings: [
            { finding: "Attempt 2 (retry): never arrived.", count: 2 },
          ],
          moreFindings: 0,
        },
        {
          scenario: "steady",
          expects: "steady is delivered.",
          count: 1,
          first: true,
          findings: [
            {
              finding: "Intact (steady): attempt 1: the body changed.",
              count: 1,
            },
          ],
          moreFindings: 0,
        },
      ],
    });
    expect(told.next.get("retry")).toEqual({
      wrong: true,
      since: minutes(5),
      lastWrongAt: minutes(5),
      wrongs: 2,
      findings: ["Attempt # (retry): never arrived."],
    });
  });

  test("in trouble, the same finding is only counted; a new one is said", () => {
    const first = Troubles.tellWrong(
      [wrong("retry", "Attempt 2 (retry): 145 s late.")],
      new Map(),
      expects,
      minutes(1),
    );
    const before = new Map([...first.next]);
    const same = Troubles.tellWrong(
      [wrong("retry", "Attempt 2 (retry): 152 s late.", 1)],
      before,
      expects,
      minutes(2),
    );
    expect(same.say).toBeNull();
    expect(same.next.get("retry")).toEqual({
      wrong: true,
      since: minutes(1),
      lastWrongAt: minutes(2),
      wrongs: 2,
      findings: ["Attempt # (retry): # s late."],
    });

    const other = Troubles.tellWrong(
      [
        wrong("retry", "Attempt 2 (retry): 160 s late.", 2, 0),
        wrong("retry", "Attempt 3 (retry): never arrived.", 2, 1),
      ],
      new Map([...same.next]),
      expects,
      minutes(3),
    );
    expect(other.say?.scenarios).toEqual([
      {
        scenario: "retry",
        expects: "retry is delivered.",
        count: 2,
        first: false,
        findings: [{ finding: "Attempt 3 (retry): never arrived.", count: 1 }],
        moreFindings: 0,
      },
    ]);
    expect(other.next.get("retry")?.wrongs).toBe(4);
  });

  test("wrong events of a scenario with nothing new are counted beside those said", () => {
    const trouble = Troubles.tellWrong(
      [wrong("steady", "the body changed")],
      new Map(),
      expects,
      minutes(1),
    ).next;
    const told = Troubles.tellWrong(
      [
        wrong("steady", "the body changed", 1, 0),
        wrong("steady", "the body changed", 1, 1),
        wrong("retry", null, 1, 2),
      ],
      new Map([...trouble]),
      expects,
      minutes(2),
    );
    expect(told.say?.alsoCounted).toBe(2);
    expect(told.say?.scenarios.map((item) => item.scenario)).toEqual(["retry"]);
    expect(told.say?.scenarios[0]?.findings).toEqual([
      { finding: "wrong, with no finding kept", count: 1 },
    ]);
  });

  test("at most three findings are listed, the rest counted", () => {
    const told = Troubles.tellWrong(
      ["a", "b", "c", "d", "e"].map((finding, n) =>
        wrong("fan-out", `finding ${finding}`, 0, n),
      ),
      new Map(),
      expects,
      noon,
    );
    expect(told.say?.scenarios[0]?.findings).toHaveLength(
      Troubles.findingsListed,
    );
    expect(told.say?.scenarios[0]?.moreFindings).toBe(2);
    expect(told.next.get("fan-out")?.findings).toHaveLength(5);
  });
});

describe("recovery", () => {
  const trouble: Troubles.Trouble = {
    wrong: true,
    since: minutes(0),
    lastWrongAt: minutes(10),
    wrongs: 14,
    findings: ["the body changed"],
  };

  test("asked only once nothing has been wrong for an hour", () => {
    expect(Troubles.quietSince(trouble, minutes(69))).toBeNull();
    expect(Troubles.quietSince(trouble, minutes(70))).toEqual(minutes(10));
    expect(Troubles.quietSince(Troubles.clear, minutes(70))).toBeNull();
  });

  test("said with when it went wrong and how many, and cleared", () => {
    expect(Troubles.recovered("steady", trouble)).toEqual({
      say: {
        scenario: "steady",
        since: minutes(0),
        lastWrongAt: minutes(10),
        wrongs: 14,
      },
      next: Troubles.clear,
    });
  });
});
