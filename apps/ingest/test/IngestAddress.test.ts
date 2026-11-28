/**
 * What the address in an ingest URL names: with sign-in on, a slug to look
 * up; with it off, `local` or an environment's identifier.
 */
import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { Option } from "effect";
import * as IngestAddress from "../src/IngestAddress.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

describe("IngestAddress.openEnvironment, with sign-in off", () => {
  const cases: ReadonlyArray<
    readonly [string, string, Option.Option<EnvironmentId>]
  > = [
    ["local is the local environment", "local", Option.some(localEnvironment)],
    [
      "an identifier names its environment",
      environmentId,
      Option.some(environmentId),
    ],
    ["a slug names nothing", "hkfz4yvz2brk", Option.none()],
    [
      "another kind of identifier names nothing",
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      Option.none(),
    ],
    ["a prefix alone names nothing", "env_", Option.none()],
    ["LOCAL is not local", "LOCAL", Option.none()],
  ];
  for (const [name, address, expected] of cases) {
    test(name, () => {
      expect(IngestAddress.openEnvironment(address)).toEqual(expected);
    });
  }
});

describe("IngestAddress.slugOf, with sign-in on", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["12 characters of lower-case base32", "hkfz4yvz2brk", true],
    ["local is not a slug", "local", false],
    ["upper case is not", "HKFZ4YVZ2BRK", false],
    ["11 characters are too few", "hkfz4yvz2br", false],
    ["13 characters are too many", "hkfz4yvz2brkx", false],
    ["letters base32 leaves out are not", "ilou12345678", false],
    ["an identifier is not", environmentId, false],
  ];
  for (const [name, address, isSlug] of cases) {
    test(name, () => {
      expect(Option.isSome(IngestAddress.slugOf(address))).toBe(isSlug);
    });
  }
});
