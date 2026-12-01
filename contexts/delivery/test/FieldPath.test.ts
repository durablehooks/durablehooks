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
});
