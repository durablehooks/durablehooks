/**
 * Search: the index the build writes, and the matching the script runs
 * over it. Every query word must begin a word of an entry; a page's title
 * ranks above a heading, and a heading above the text.
 */
import { describe, expect, test } from "bun:test";
import {
  buildIndex,
  type Entry,
  excerpt,
  isIndex,
  search,
  type SearchIndex,
  tokenize,
} from "../src/Search.ts";
import { manifest } from "./fixtures.ts";

const index = (...entries: ReadonlyArray<Entry>): SearchIndex => ({
  version: 1,
  entries,
});

describe("the index", () => {
  test("has an entry per section, with its page, heading and address", () => {
    const built = buildIndex(manifest);
    expect(built.version).toBe(1);
    expect(built.entries[0]).toEqual([
      "Welcome",
      "",
      "/docs",
      "Read the setup, or below.",
    ]);
    expect(built.entries).toContainEqual([
      "Setup",
      "Install",
      "/docs/guides/setup#install",
      "bun install",
    ]);
    expect(built.entries).toHaveLength(
      manifest.pages.reduce((count, page) => count + page.sections.length, 0),
    );
  });

  test("is plain JSON, and is known when read back", () => {
    const read: unknown = JSON.parse(JSON.stringify(buildIndex(manifest)));
    expect(isIndex(read)).toBe(true);
    expect(isIndex({ version: 2, entries: [] })).toBe(false);
    expect(isIndex(null)).toBe(false);
  });
});

describe("tokenize", () => {
  test("folds case and accents, and splits at anything not a letter or digit", () => {
    expect(tokenize("Déjà-vu: dh_send v2!")).toEqual([
      "deja",
      "vu",
      "dh",
      "send",
      "v2",
    ]);
    expect(tokenize("  ")).toEqual([]);
  });
});

describe("search", () => {
  const entries = index(
    ["Deliveries", "", "/d", "What happens after a message is received."],
    ["Deliveries", "Retries", "/d#retries", "A delivery is attempted once."],
    ["CLI", "", "/cli", "dh does what the dashboard does."],
    ["CLI", "Watching", "/cli#watching", "dh tail prints each delivery."],
    ["Keys", "", "/keys", "Make a key for CI."],
  );

  test("finds nothing for nothing", () => {
    expect(search(entries, "")).toEqual([]);
    expect(search(entries, "  ,. ")).toEqual([]);
  });

  test("matches each word by the start of a word", () => {
    expect(search(entries, "retr").map((each) => each.url)).toEqual([
      "/d#retries",
    ]);
    expect(search(entries, "etries")).toEqual([]);
  });

  test("needs every word of the query", () => {
    expect(search(entries, "dh tail").map((each) => each.url)).toEqual([
      "/cli#watching",
    ]);
    expect(search(entries, "dh nothing")).toEqual([]);
  });

  test("ranks a page's title above a heading above the text", () => {
    const urls = search(entries, "deliver").map((each) => each.url);
    // The page called Deliveries first; then its section, whose text has
    // the word; then text alone, in reading order.
    expect(urls).toEqual(["/d", "/d#retries", "/cli#watching"]);
    expect(search(entries, "watch")[0]?.url).toBe("/cli#watching");
  });

  test("ranks a whole word above the start of one", () => {
    const ranked = search(
      index(["A", "", "/a", "keyboard"], ["B", "", "/b", "key"]),
      "key",
    );
    expect(ranked.map((each) => each.url)).toEqual(["/b", "/a"]);
  });

  test("counts a page's title once, for its first entry", () => {
    expect(search(entries, "cli").map((each) => each.url)).toEqual([
      "/cli",
      "/cli#watching",
    ]);
    const [first, second] = search(entries, "cli");
    expect((first?.score ?? 0) > (second?.score ?? 0)).toBe(true);
  });

  test("keeps at most the limit", () => {
    expect(search(entries, "d", 2)).toHaveLength(2);
  });
});

describe("excerpt", () => {
  test("cuts the text around the first hit, and says where it was cut", () => {
    const text = `${"a ".repeat(100)}the needle is here ${"b ".repeat(100)}`;
    const cut = excerpt(text, ["needle"], 60);
    expect(cut.hit).toBe("needle");
    expect(cut.before.startsWith("…")).toBe(true);
    expect(cut.after.endsWith("…")).toBe(true);
    expect(
      cut.before.length + cut.hit.length + cut.after.length,
    ).toBeLessThanOrEqual(62);
  });

  test("finds the start of a word, whatever its case", () => {
    expect(excerpt("Retries are next.", ["retr"])).toEqual({
      before: "",
      hit: "Retr",
      after: "ies are next.",
    });
    expect(excerpt("unretried", ["retr"]).hit).toBe("");
  });

  test("is the text's start when nothing in it matched", () => {
    expect(excerpt("Short.", ["x"])).toEqual({
      before: "",
      hit: "",
      after: "Short.",
    });
    expect(excerpt("y".repeat(200), ["x"], 10).after).toBe(
      `${"y".repeat(10)}…`,
    );
  });
});
