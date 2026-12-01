/**
 * The keyring: the one in code is well formed, a keyring that lists a
 * version twice or seals with none or two is refused, the override's
 * syntax reads to the same, and the names and the bound versions follow
 * from it.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import * as SecretsKeyring from "../src/SecretsKeyring.ts";
import { secretNameOf } from "../src/SecretsKeySecretName.ts";

const decode = Schema.decodeUnknownResult(SecretsKeyring.Keyring);
const fromSetting = Schema.decodeUnknownResult(
  SecretsKeyring.KeyringFromString,
);

describe("SecretsKeyring", () => {
  test("the keyring in code is well formed, and seals with one version", () => {
    expect(Result.isSuccess(decode(SecretsKeyring.keyring))).toBe(true);
    expect(SecretsKeyring.keyring).toEqual([{ version: 1, state: "sealing" }]);
    expect(SecretsKeyring.sealingOf(SecretsKeyring.keyring)).toBe(1);
  });

  test("a version listed twice, or no sealing version or two, is refused", () => {
    for (const lines of [
      [],
      [{ version: 1, state: "reading" }],
      [
        { version: 1, state: "sealing" },
        { version: 2, state: "sealing" },
      ],
      [
        { version: 1, state: "sealing" },
        { version: 1, state: "reading" },
      ],
      [{ version: 0, state: "sealing" }],
      [{ version: 1.5, state: "sealing" }],
      [{ version: 1, state: "spare" }],
    ]) {
      expect([lines, Result.isFailure(decode(lines))]).toEqual([lines, true]);
    }
  });

  test("the override is read as `<version>:<state>`, separated by commas", () => {
    expect(Result.getOrThrow(fromSetting("1:reading, 2:sealing"))).toEqual([
      { version: 1, state: "reading" },
      { version: 2, state: "sealing" },
    ]);
    expect(Result.getOrThrow(fromSetting("2:sealing,1:retiring"))).toEqual([
      { version: 2, state: "sealing" },
      { version: 1, state: "retiring" },
    ]);
    for (const text of [
      "",
      "1",
      "1:reading",
      "one:sealing",
      "1:sealing,1:reading",
      "1:sealing,2:sealing",
      "1:open",
    ]) {
      expect([text, Result.isFailure(fromSetting(text))]).toEqual([text, true]);
    }
  });

  test("the Worker binds every version but those retiring", () => {
    const lines = Result.getOrThrow(
      fromSetting("3:sealing,1:retiring,2:reading"),
    );
    expect(SecretsKeyring.boundOf(lines)).toEqual([2, 3]);
    expect(SecretsKeyring.sealingOf(lines)).toBe(3);
  });

  test("version 1 keeps the name it had; every other carries its number", () => {
    expect(secretNameOf(1)).toBe("DURABLEHOOKS_SECRETS_KEY");
    expect(secretNameOf(2)).toBe("DURABLEHOOKS_SECRETS_KEY_2");
    expect(secretNameOf(12)).toBe("DURABLEHOOKS_SECRETS_KEY_12");
  });
});
