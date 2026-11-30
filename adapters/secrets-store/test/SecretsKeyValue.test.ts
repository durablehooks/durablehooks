/**
 * How the secrets key is written as text: 64 hexadecimal characters, as
 * Alchemy's `Random` writes 32 random bytes. The development key is one.
 */
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as SecretsKeyValue from "../src/SecretsKeyValue.ts";

describe("SecretsKeyValue", () => {
  test("64 hexadecimal characters are a key of 32 bytes", () => {
    const bytes = SecretsKeyValue.decode("0f".repeat(32));
    expect(Option.getOrThrow(bytes)).toEqual(new Uint8Array(32).fill(15));
    expect(Option.isSome(SecretsKeyValue.decode("0F".repeat(32)))).toBe(true);
  });

  test("anything else is not a key", () => {
    for (const text of [
      "",
      "0f".repeat(31),
      "0f".repeat(33),
      `${"0f".repeat(31)}0g`,
      // The same 32 bytes in base64 are not taken for them.
      Buffer.from(new Uint8Array(32).fill(15)).toString("base64"),
    ]) {
      expect(Option.isNone(SecretsKeyValue.decode(text))).toBe(true);
    }
  });

  test("the development key is a key", () => {
    expect(
      Option.isSome(SecretsKeyValue.decode(SecretsKeyValue.developmentKey)),
    ).toBe(true);
  });
});
