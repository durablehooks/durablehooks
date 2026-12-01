/**
 * How a secrets key is written as text: 64 hexadecimal characters, as the
 * bootstrap writes 32 random bytes. Each version's development key is one,
 * and no two versions' are the same.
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

  test("each version's development key is a key, and its own", () => {
    const keys = [1, 2, 3, 12, 9999].map(SecretsKeyValue.developmentKey);
    for (const key of keys) {
      expect(Option.isSome(SecretsKeyValue.decode(key))).toBe(true);
    }
    expect(new Set(keys).size).toBe(keys.length);
    // Version 1's is the one local stacks had before the key had versions,
    // so a local stack's stored secrets still decrypt.
    expect(SecretsKeyValue.developmentKey(1)).toBe(
      "6c6f63616c2d6f6e6c792d6e6f742d612d7365637265742d64757261626c6521",
    );
  });
});
