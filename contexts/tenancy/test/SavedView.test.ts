/** What a saved view's name and search may be, with no database. */
import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import * as SavedView from "../src/domain/SavedView.ts";

const name = (text: string) =>
  Result.match(SavedView.readName(text), {
    onSuccess: (kept) => ({ kept }),
    onFailure: (error) => ({ refused: error.field }),
  });

const search = (
  screen: SavedView.SavedViewScreen,
  given: Record<string, string>,
) =>
  Result.match(SavedView.readSearch(screen, given), {
    onSuccess: (kept) => ({ kept }),
    onFailure: (error) => ({ refused: error.message }),
  });

describe("SavedView", () => {
  test("a name is trimmed, and has 1 to 60 characters", () => {
    expect(name("  Failed to app ")).toEqual({ kept: "Failed to app" });
    expect(name("")).toEqual({ refused: "name" });
    expect(name(" \t ")).toEqual({ refused: "name" });
    expect(name("x".repeat(60))).toEqual({ kept: "x".repeat(60) });
    expect(name("x".repeat(61))).toEqual({ refused: "name" });
    // Characters, not UTF-16 units: sixty emoji are sixty characters.
    expect(name("🦊".repeat(60))).toEqual({ kept: "🦊".repeat(60) });
  });

  test("each list keeps its own keys, and never a page or an open request", () => {
    expect(
      search("requests", {
        source: "stripe",
        deliveries: "failed",
        verification: "failed",
        since: "24h",
        columns: "data.object.amount",
        q: "amount:100",
      }),
    ).toEqual({
      kept: {
        source: "stripe",
        deliveries: "failed",
        verification: "failed",
        since: "24h",
        columns: "data.object.amount",
        q: "amount:100",
      },
    });
    expect(
      search("deliveries", {
        status: "failed",
        destination: "app",
        since: "1h",
      }),
    ).toEqual({ kept: { status: "failed", destination: "app", since: "1h" } });
    for (const [screen, key] of [
      ["requests", "before"],
      ["requests", "request"],
      ["requests", "status"],
      ["deliveries", "before"],
      ["deliveries", "request"],
      ["deliveries", "q"],
    ] as const) {
      expect(search(screen, { [key]: "x" })).toEqual({
        refused: expect.stringContaining(`cannot keep "${key}"`),
      });
    }
  });

  test("an empty value is left out, and a long one refused", () => {
    expect(search("requests", { source: "", q: "x" })).toEqual({
      kept: { q: "x" },
    });
    expect(search("requests", { q: "x".repeat(500) })).toEqual({
      kept: { q: "x".repeat(500) },
    });
    expect(search("requests", { q: "x".repeat(501) })).toEqual({
      refused: expect.stringContaining("at most 500"),
    });
  });
});
