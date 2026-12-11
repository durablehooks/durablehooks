/** A wait as a setting writes it: seconds, decimals allowed, as a Duration. */
import { describe, expect, test } from "bun:test";
import { Duration, Exit, Schema } from "effect";
import { SecondsFromString } from "../src/SecondsFromString.ts";

const decode = Schema.decodeUnknownExit(SecondsFromString);

const millisOf = (text: string) =>
  Exit.match(decode(text), {
    onSuccess: Duration.toMillis,
    onFailure: () => "refused" as const,
  });

describe("SecondsFromString", () => {
  test("reads whole seconds and fractions of one, to the millisecond", () => {
    expect(millisOf("30")).toBe(30_000);
    expect(millisOf("1")).toBe(1_000);
    expect(millisOf("1.5")).toBe(1_500);
    expect(millisOf("0.02")).toBe(20);
    expect(millisOf("0.001")).toBe(1);
    expect(millisOf("0.0015")).toBe(2);
  });

  test("refuses what is not a wait of at least a millisecond", () => {
    for (const text of ["0", "0.0004", "-1", "abc", "", "Infinity", "NaN"]) {
      expect(millisOf(text)).toBe("refused");
    }
  });
});
