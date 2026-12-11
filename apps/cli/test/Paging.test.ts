/**
 * A list's page as `dh requests list` and `dh deliveries list` print it:
 * one line an item, and when there is more, the `--before` that shows it.
 */
import { describe, expect, test } from "bun:test";
import * as Paging from "../src/Paging.ts";

describe("Paging.lines", () => {
  const line = (id: string) => `line ${id}`;

  test("a page with more after it ends by saying how to get the next", () => {
    expect(
      Paging.lines(
        { items: ["req_3", "req_2"], next: "req_2" },
        line,
        "No requests yet.",
      ),
    ).toBe("line req_3\nline req_2\n\nMore: --before req_2");
  });

  test("the last page says nothing more", () => {
    expect(
      Paging.lines({ items: ["req_1"], next: null }, line, "No requests yet."),
    ).toBe("line req_1");
  });

  test("an empty list says so", () => {
    expect(
      Paging.lines({ items: [], next: null }, line, "No requests yet."),
    ).toBe("No requests yet.");
  });
});
