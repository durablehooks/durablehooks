/**
 * What `workers/no-shared-work` refuses, given the syntax tree of a call
 * as the linter hands it over, written by hand so the test needs no parser.
 */
import { expect, test } from "bun:test";
import plugin from "../plugin.js";

const reports = (object: string, property: string): number => {
  let found = 0;
  const visitors = plugin.rules["no-shared-work"].create({
    report: () => found++,
  }) as Record<string, ((node: object) => void) | undefined>;
  visitors["MemberExpression"]?.({
    type: "MemberExpression",
    computed: false,
    object: { type: "Identifier", name: object },
    property: { type: "Identifier", name: property },
  });
  return found;
};

test("refuses every cache that makes a second caller wait on the first", () => {
  for (const [object, property] of [
    ["Effect", "cached"],
    ["Effect", "cachedWithTTL"],
    ["Effect", "cachedInvalidateWithTTL"],
    ["Cache", "make"],
    ["Cache", "makeWith"],
    ["ScopedCache", "make"],
  ] as const) {
    expect(reports(object, property)).toBe(1);
  }
});

test("lets other calls by, a module's own `cached` among them", () => {
  expect(reports("Effect", "succeed")).toBe(0);
  expect(reports("AppShell", "cached")).toBe(0);
  expect(reports("Kept", "make")).toBe(0);
});
