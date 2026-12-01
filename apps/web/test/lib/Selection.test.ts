/**
 * Which row of a list is selected, and where J and K move, for lists that
 * open a row beside them: by its own key, and by what it opens when two
 * rows open the same thing (a request's two deliveries).
 */
import { describe, expect, test } from "bun:test";
import * as Selection from "#lib/selection";

const rows = [
  { key: "d1", opens: "r1" },
  { key: "d2", opens: "r1" },
  { key: "d3", opens: "r2" },
];

describe("selected", () => {
  test("nothing open and nothing moved to is nothing", () => {
    expect(Selection.selected(rows, undefined, null)).toBeUndefined();
  });

  test("the row moved to, while nothing is open", () => {
    expect(Selection.selected(rows, undefined, "d3")?.key).toBe("d3");
  });

  test("the row moved to, while it opens what is open", () => {
    expect(Selection.selected(rows, "r1", "d2")?.key).toBe("d2");
  });

  test("the first row that opens what is open, when the cursor is elsewhere or gone", () => {
    expect(Selection.selected(rows, "r1", "d3")?.key).toBe("d1");
    expect(Selection.selected(rows, "r2", "gone")?.key).toBe("d3");
  });

  test("nothing, when what is open is not on this page", () => {
    expect(Selection.selected(rows, "r9", null)).toBeUndefined();
  });
});

describe("step", () => {
  test("from nothing, J and K both go to the first row", () => {
    expect(Selection.step(rows, undefined, null, 1)?.key).toBe("d1");
    expect(Selection.step(rows, undefined, null, -1)?.key).toBe("d1");
    expect(Selection.step(rows, "r9", null, 1)?.key).toBe("d1");
  });

  test("J and K go to the next and previous row, a delivery at a time", () => {
    expect(Selection.step(rows, "r1", "d1", 1)).toEqual(rows[1]);
    expect(Selection.step(rows, "r1", "d2", 1)).toEqual(rows[2]);
    expect(Selection.step(rows, "r2", "d3", -1)).toEqual(rows[1]);
  });

  test("they stop at either end", () => {
    expect(Selection.step(rows, undefined, "d3", 1)?.key).toBe("d3");
    expect(Selection.step(rows, undefined, "d1", -1)?.key).toBe("d1");
  });

  test("an empty list has nowhere to go", () => {
    expect(Selection.step([], undefined, null, 1)).toBeUndefined();
  });
});
