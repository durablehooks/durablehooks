import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as MachineName from "../src/MachineName.ts";

const none: MachineName.Sources = {
  flag: Option.none(),
  variable: Option.none(),
  computerName: Option.none(),
  hostname: "",
};

describe("MachineName.choose", () => {
  const cases: ReadonlyArray<
    readonly [string, Partial<MachineName.Sources>, string]
  > = [
    [
      "--name first",
      {
        flag: Option.some("from flag"),
        variable: Option.some("from variable"),
        computerName: Option.some("Mara's MacBook"),
        hostname: "maras-mbp.local",
      },
      "from flag",
    ],
    [
      "then DURABLEHOOKS_MACHINE",
      {
        variable: Option.some("from variable"),
        computerName: Option.some("Mara's MacBook"),
        hostname: "maras-mbp.local",
      },
      "from variable",
    ],
    [
      "then the computer's name",
      {
        computerName: Option.some("Mara's MacBook\n"),
        hostname: "maras-mbp.local",
      },
      "Mara's MacBook",
    ],
    [
      "then the hostname without .local",
      { hostname: "maras-mbp.local" },
      "maras-mbp",
    ],
    ["a hostname without .local is kept", { hostname: "build-01" }, "build-01"],
    [
      "blank sources are passed over",
      { flag: Option.some("   "), variable: Option.some(""), hostname: "box" },
      "box",
    ],
    ["nothing at all", {}, MachineName.fallback],
    [
      "trimmed and cut to 64 characters",
      { flag: Option.some(`  ${"x".repeat(70)}  `) },
      "x".repeat(64),
    ],
    [
      "cut by character, never inside one",
      { flag: Option.some("🦊".repeat(40)) },
      "🦊".repeat(32),
    ],
  ];
  for (const [name, sources, expected] of cases) {
    test(name, () => {
      expect(MachineName.choose({ ...none, ...sources })).toBe(expected);
    });
  }
});
