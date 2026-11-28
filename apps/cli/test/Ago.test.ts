import { describe, expect, test } from "bun:test";
import { Duration, Exit, Schema } from "effect";
import { Ago } from "../src/Ago.ts";

const decode = Schema.decodeUnknownExit(Ago);

describe("Ago", () => {
  const read: ReadonlyArray<readonly [string, Duration.Duration]> = [
    ["90m", Duration.minutes(90)],
    ["24h", Duration.hours(24)],
    ["7d", Duration.days(7)],
    ["30s", Duration.seconds(30)],
    ["99999s", Duration.seconds(99_999)],
  ];
  for (const [text, length] of read) {
    test(`${text} is ${Duration.format(length)}`, () => {
      expect(decode(text)).toEqual(Exit.succeed(length));
    });
  }

  const refused = [
    "0m",
    "01m",
    "1.5h",
    "-3m",
    "1e2s",
    "100000s",
    "90",
    "m",
    "",
    "7w",
  ];
  for (const text of refused) {
    test(`${JSON.stringify(text)} is refused, in words a person can act on`, () => {
      const exit = decode(text);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain(
        "Expected a number and a unit of s, m, h or d, such as 90m, 24h or 7d",
      );
    });
  }

  test("a length encodes in the largest unit it is a whole number of", () => {
    const encode = Schema.encodeSync(Ago);
    expect(encode(Duration.days(2))).toBe("2d");
    expect(encode(Duration.minutes(90))).toBe("90m");
    expect(encode(Duration.seconds(61))).toBe("61s");
  });
});
