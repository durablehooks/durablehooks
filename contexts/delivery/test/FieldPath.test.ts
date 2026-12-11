/**
 * The paths a list of requests may show as columns: which are taken, how
 * each is given to SQLite, and how a long value is cut.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import * as FieldPath from "../src/domain/FieldPath.ts";

const valid = Schema.is(FieldPath.FieldPath);
const validAll = Schema.is(FieldPath.FieldPaths);

describe("FieldPath", () => {
  test.each([
    "type",
    "data.object.amount",
    "line-items[0].id",
    "items[0][1]",
    "[0].id",
    "a_b.C-9",
  ])("takes %s", (path) => {
    expect(valid(path)).toBe(true);
  });

  test.each([
    "",
    ".type",
    "type.",
    "a..b",
    "a.[0]",
    "a[x]",
    "a b",
    "$.a",
    "a.*",
    'a."b"',
    "a,b",
    "a".repeat(FieldPath.maxLength + 1),
  ])("refuses %p", (path) => {
    expect(valid(path)).toBe(false);
  });

  test("at most three, each once", () => {
    expect(validAll(["a", "b", "c"])).toBe(true);
    expect(validAll(["a", "b", "c", "d"])).toBe(false);
    expect(validAll(["a", "a"])).toBe(false);
  });

  test("is given to SQLite with every key quoted", () => {
    expect(FieldPath.jsonPath("data.object.amount")).toBe(
      '$."data"."object"."amount"',
    );
    expect(FieldPath.jsonPath("line-items[0].id")).toBe(
      '$."line-items"[0]."id"',
    );
    expect(FieldPath.jsonPath("[2]")).toBe("$[2]");
  });

  test("a long value is cut, with an ellipsis", () => {
    expect(FieldPath.capped("x".repeat(200))).toHaveLength(200);
    const cut = FieldPath.capped("x".repeat(201));
    expect(cut).toHaveLength(200);
    expect(cut.endsWith("…")).toBe(true);
  });

  test("a list is read from commas", () => {
    expect(FieldPath.split(" a, b.c ,,")).toEqual(["a", "b.c"]);
    expect(FieldPath.split("")).toEqual([]);
  });

  const cutString = FieldPath.capped(JSON.stringify("y".repeat(300)));
  const cutObject = FieldPath.capped(JSON.stringify({ a: "z".repeat(300) }));

  test.each([
    [
      "a string, without its quotes",
      '"cus_Qe81"',
      { kind: "Text", text: "cus_Qe81" },
    ],
    ["a string's escapes, read", '"a\\"b"', { kind: "Text", text: 'a"b' }],
    ["a number, as it is", "1200", { kind: "Text", text: "1200" }],
    ["a decimal, as it is", "12.5", { kind: "Text", text: "12.5" }],
    ["a boolean, as it is", "true", { kind: "Text", text: "true" }],
    ["JSON's null, apart", "null", { kind: "Null" }],
    ["nothing at the path, apart", null, { kind: "Missing" }],
    ["an object, as JSON", '{"a":1}', { kind: "Json", text: '{"a":1}' }],
    ["an array, as JSON", "[1,2]", { kind: "Json", text: "[1,2]" }],
    [
      "a string cut short, without its opening quote, with its ellipsis",
      cutString,
      { kind: "Text", text: cutString.slice(1) },
    ],
    [
      "an object cut short, as it was",
      cutObject,
      { kind: "Json", text: cutObject },
    ],
  ] as const)("shows %s", (_, value, expected) => {
    expect(FieldPath.shown(value)).toEqual(expected);
  });

  test("a string cut short ends with the ellipsis and no quote", () => {
    const shown = FieldPath.shown(cutString);
    expect(shown.kind === "Text" && shown.text.startsWith("y")).toBe(true);
    expect(shown.kind === "Text" && shown.text.endsWith("…")).toBe(true);
  });

  test("a string cut short has its escapes read, as a whole one's are", () => {
    const quoted = FieldPath.capped(
      JSON.stringify(`He said "hello"\n${"y".repeat(300)}`),
    );
    expect(FieldPath.shown(quoted)).toEqual({
      kind: "Text",
      text: `He said "hello"\n${"y".repeat(179)}…`,
    });
  });

  test.each([
    ["a backslash", `${"y".repeat(197)}\\`],
    ["a quote's", `${"y".repeat(197)}"`],
    ["a control character's", `${"y".repeat(195)}\u0001`],
  ])("an escape cut in half by the cut is left out: %s", (_, text) => {
    // Each ends in an escape that straddles the 199th character of its
    // JSON text, so the cut leaves half of it.
    const cut = FieldPath.capped(JSON.stringify(`${text}${"z".repeat(50)}`));
    const shown = FieldPath.shown(cut);
    expect(shown.kind).toBe("Text");
    expect(shown.kind === "Text" && shown.text).toMatch(/^y+…$/);
  });
});
