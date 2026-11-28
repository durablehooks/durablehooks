/** Heading ids: what a reader would guess, and never one twice on a page. */
import { describe, expect, test } from "bun:test";
import { slug, slugger } from "../src/Slug.ts";

describe("slug", () => {
  test.each([
    ["Start the stack", "start-the-stack"],
    ["What `dh send` does", "what-dh-send-does"],
    ["Deliveries & attempts", "deliveries-attempts"],
    ["  Spaces   around  ", "spaces-around"],
    ["Café déjà vu", "cafe-deja-vu"],
    ["snake_case-and-dash", "snake_case-and-dash"],
    ["???", "section"],
  ])("%p is %p", (text, expected) => {
    expect(slug(text)).toBe(expected);
  });
});

describe("slugger", () => {
  test("numbers a repeat from 1, and keeps the first as it is", () => {
    const next = slugger();
    expect(["Usage", "Usage", "Usage", "Other"].map(next)).toEqual([
      "usage",
      "usage-1",
      "usage-2",
      "other",
    ]);
  });

  test("does not give out an id already taken", () => {
    const next = slugger(["main"]);
    expect(next("Main")).toBe("main-1");
  });

  test("an id depends only on the headings before it", () => {
    const a = slugger();
    const b = slugger();
    expect([a("One"), a("Two")]).toEqual([b("One"), b("Two")]);
  });
});
