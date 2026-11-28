import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as IngestRoute from "../src/IngestRoute.ts";

describe("IngestRoute", () => {
  test("reads the address and the sender's own path", () => {
    expect(IngestRoute.parse("/in/hkfz4yvz2brk/stripe/events")).toEqual(
      Option.some({ address: "hkfz4yvz2brk", path: "/stripe/events" }),
    );
  });

  test("the path is / when nothing follows the address", () => {
    expect(IngestRoute.parse("/in/local")).toEqual(
      Option.some({ address: "local", path: "/" }),
    );
    expect(IngestRoute.parse("/in/local/")).toEqual(
      Option.some({ address: "local", path: "/" }),
    );
  });

  test("is None for anything that is not an ingest URL", () => {
    for (const pathname of ["/", "/in", "/in/", "/v1/in/local", "/inn/local"]) {
      expect(Option.isNone(IngestRoute.parse(pathname))).toBe(true);
    }
  });

  test("pathFor is what parse reads back", () => {
    expect(IngestRoute.parse(IngestRoute.pathFor("local"))).toEqual(
      Option.some({ address: "local", path: "/" }),
    );
  });
});
