import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { Option } from "effect";
import * as IngestAddress from "../src/IngestAddress.ts";
import * as IngestRoute from "../src/IngestRoute.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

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

describe("IngestAddress", () => {
  test("with sign-in off, local is the local environment", () => {
    expect(IngestAddress.openEnvironment("local")).toEqual(
      Option.some(localEnvironment),
    );
  });

  test("with sign-in off, an identifier names its environment", () => {
    expect(IngestAddress.openEnvironment(environmentId)).toEqual(
      Option.some(environmentId),
    );
  });

  test("with sign-in off, anything else names nothing", () => {
    for (const address of ["hkfz4yvz2brk", "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"]) {
      expect(Option.isNone(IngestAddress.openEnvironment(address))).toBe(true);
    }
  });

  test("a slug is 12 characters of lower-case base32", () => {
    expect(Option.isSome(IngestAddress.slugOf("hkfz4yvz2brk"))).toBe(true);
    for (const address of [
      "local",
      "HKFZ4YVZ2BRK",
      "hkfz4yvz2br",
      "ilou12345678",
      environmentId,
    ]) {
      expect(Option.isNone(IngestAddress.slugOf(address))).toBe(true);
    }
  });
});
