/**
 * The `q` of a list of requests, as the API reads its one query parameter:
 * none, the terms, and a refusal that names the term.
 */
import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import * as RequestSearch from "../src/RequestSearch.ts";

describe("RequestSearch.read", () => {
  test("none is no search", () => {
    expect(RequestSearch.read(undefined)).toEqual(Result.succeed(undefined));
    expect(RequestSearch.read("  ")).toEqual(Result.succeed(undefined));
  });

  test("reads the terms", () => {
    expect(RequestSearch.read("type:invoice.paid acme")).toEqual(
      Result.succeed([
        { _tag: "Field", path: "type", value: "invoice.paid" },
        { _tag: "Text", text: "acme" },
      ]),
    );
  });

  test("refuses with the term and why", () => {
    const read = RequestSearch.read("acme a..b:1");
    expect(Result.isFailure(read)).toBe(true);
    if (Result.isFailure(read)) {
      expect(read.failure).toBeInstanceOf(RequestSearch.InvalidSearch);
      expect(read.failure.term).toBe("a..b:1");
      expect(read.failure.message).toContain("is not a field's path");
    }
  });
});
