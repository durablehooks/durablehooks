/** The names people give workspaces, environments and keys. */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Option, Schema } from "effect";
import { DisplayName } from "../src/domain/Workspace.ts";

describe("DisplayName", () => {
  const decode = Schema.decodeUnknownOption(DisplayName);

  it.effect("is 1 to 64 characters with no space at either end", () =>
    Effect.sync(() => {
      for (const name of ["a", "ci pipeline", "x".repeat(64)]) {
        expect(Option.isSome(decode(name))).toBe(true);
      }
      for (const name of ["", " ", " ci", "ci ", "x".repeat(65)]) {
        expect(Option.isNone(decode(name))).toBe(true);
      }
    }),
  );
});
