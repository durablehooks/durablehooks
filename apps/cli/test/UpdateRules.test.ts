import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as UpdateRules from "../src/UpdateRules.ts";

const { day } = UpdateRules;
const now = 100 * day;

describe("UpdateRules.mayCheck", () => {
  const release: UpdateRules.Circumstances = {
    released: "0.0.1",
    ci: undefined,
    optedOut: undefined,
    stderrIsTerminal: true,
  };
  const cases: ReadonlyArray<
    readonly [string, Partial<UpdateRules.Circumstances>, boolean]
  > = [
    ["a release at a terminal", {}, true],
    ["a development build never asks", { released: undefined }, false],
    ["stderr not a terminal", { stderrIsTerminal: false }, false],
    ["in CI", { ci: "true" }, false],
    ["in CI that says 1", { ci: "1" }, false],
    ["CI=false is not CI", { ci: "false" }, true],
    ["CI empty is not CI", { ci: "" }, true],
    ["opted out", { optedOut: "1" }, false],
    ["opted out with any word", { optedOut: "yes" }, false],
    [
      "DURABLEHOOKS_NO_UPDATE_CHECK=0 is not opted out",
      { optedOut: "0" },
      true,
    ],
  ];
  for (const [name, given, expected] of cases) {
    test(name, () => {
      expect(UpdateRules.mayCheck({ ...release, ...given })).toBe(expected);
    });
  }
});

describe("UpdateRules.isNewer", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["0.0.2", "0.0.1", true],
    ["0.1.0", "0.0.9", true],
    ["1.0.0", "0.9.9", true],
    ["0.0.10", "0.0.9", true],
    ["0.0.1", "0.0.1", false],
    ["0.0.1", "0.0.2", false],
    ["0.0.2-beta.1", "0.0.1", false],
    ["latest", "0.0.1", false],
    ["0.0.2", "0.0.0-dev", false],
  ];
  for (const [latest, current, expected] of cases) {
    test(`${latest} against ${current}: ${expected ? "newer" : "not newer"}`, () => {
      expect(UpdateRules.isNewer(latest, current)).toBe(expected);
    });
  }
});

describe("UpdateRules.checkDue", () => {
  const cases: ReadonlyArray<
    readonly [string, Option.Option<UpdateRules.State>, boolean]
  > = [
    ["never asked", Option.none(), true],
    [
      "asked an hour ago",
      Option.some({ checkedAt: now - day / 24, latest: null }),
      false,
    ],
    [
      "asked a day ago",
      Option.some({ checkedAt: now - day, latest: "0.0.1" }),
      true,
    ],
    [
      "asked in the future (a clock moved back)",
      Option.some({ checkedAt: now + day, latest: null }),
      true,
    ],
  ];
  for (const [name, state, expected] of cases) {
    test(name, () => {
      expect(UpdateRules.checkDue(state, now)).toBe(expected);
    });
  }
});

describe("UpdateRules.notice", () => {
  const said =
    "dh 0.0.2 is out (this is 0.0.1). Update: npm install -g durablehooks";
  const cases: ReadonlyArray<
    readonly [string, Option.Option<UpdateRules.State>, string | undefined]
  > = [
    ["nothing kept", Option.none(), undefined],
    ["npm has none", Option.some({ checkedAt: now, latest: null }), undefined],
    [
      "npm has this one",
      Option.some({ checkedAt: now, latest: "0.0.1" }),
      undefined,
    ],
    [
      "a newer one, never said",
      Option.some({ checkedAt: now, latest: "0.0.2" }),
      said,
    ],
    [
      "a newer one, said an hour ago",
      Option.some({ checkedAt: now, latest: "0.0.2", toldAt: now - day / 24 }),
      undefined,
    ],
    [
      "a newer one, said a day ago",
      Option.some({ checkedAt: now, latest: "0.0.2", toldAt: now - day }),
      said,
    ],
    [
      "an older one",
      Option.some({ checkedAt: now, latest: "0.0.0" }),
      undefined,
    ],
  ];
  for (const [name, state, expected] of cases) {
    test(name, () => {
      expect(
        Option.getOrUndefined(UpdateRules.notice(state, "0.0.1", now)),
      ).toBe(expected);
    });
  }
});
