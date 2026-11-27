import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { SourceName, sourceOf } from "../src/domain/Names.ts";
import { RoutingDefinition } from "../src/domain/RoutingDefinition.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);
const stripe = SourceName.make("stripe");

const definition = decode({
  destinations: {
    billing: { url: "http://localhost:3000/webhooks/stripe" },
    audit: { url: "https://audit.example.com/in" },
  },
  connections: [
    { source: "stripe", destination: "billing" },
    { source: "stripe", destination: "audit" },
    { source: "github", destination: "audit" },
  ],
});

describe("RoutingDefinition", () => {
  test("a source's webhooks go to every destination connected to it", () => {
    expect(definition.targetsFor(stripe)).toEqual([
      { destination: "billing", url: "http://localhost:3000/webhooks/stripe" },
      { destination: "audit", url: "https://audit.example.com/in" },
    ] as never);
  });

  test("a source with no connection goes nowhere", () => {
    expect(definition.targetsFor(SourceName.make("shopify"))).toEqual([]);
    expect(RoutingDefinition.empty.targetsFor(stripe)).toEqual([]);
  });

  test("refuses a connection to a destination that does not exist", () => {
    expect(() =>
      decode({
        destinations: {},
        connections: [{ source: "stripe", destination: "billing" }],
      }),
    ).toThrow(/there is no destination "billing"/);
  });

  test("refuses the same connection twice", () => {
    expect(() =>
      decode({
        destinations: { billing: { url: "http://localhost:3000" } },
        connections: [
          { source: "stripe", destination: "billing" },
          { source: "stripe", destination: "billing" },
        ],
      }),
    ).toThrow(/listed twice/);
  });

  test("refuses a destination URL that is not http or https", () => {
    for (const url of ["localhost:3000", "ftp://example.com", "not a url"]) {
      expect(() =>
        decode({ destinations: { billing: { url } }, connections: [] }),
      ).toThrow();
    }
  });

  test("refuses names that are not lower-case slugs", () => {
    expect(() =>
      decode({
        destinations: { "My App": { url: "http://localhost:3000" } },
        connections: [],
      }),
    ).toThrow(/destination "My App"/);
  });
});

describe("sourceOf", () => {
  test("is the first segment of the path", () => {
    expect(sourceOf("/stripe")).toEqual(Option.some(stripe));
    expect(sourceOf("/stripe/events/1")).toEqual(Option.some(stripe));
  });

  test("is None when the path names no source", () => {
    expect(Option.isNone(sourceOf("/"))).toBe(true);
    expect(Option.isNone(sourceOf("/Not A Name/x"))).toBe(true);
  });
});
