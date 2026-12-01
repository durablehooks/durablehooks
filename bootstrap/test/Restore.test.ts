/**
 * A restore's checks, made before anything is planned: a key with the
 * fingerprint saved beside it is taken; one that is not a key, does not
 * have that fingerprint, comes without the other half, or is for a
 * version the keyring does not have, stops the run, saying which variable
 * and never the key. And the `.env` files that would set one are found.
 */
import { describe, expect, test } from "bun:test";
import * as SecretsKeyFingerprint from "@durablehooks/secrets-store/SecretsKeyFingerprint";
import type { Keyring } from "@durablehooks/secrets-store/SecretsKeyring";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit, Option, Redacted } from "effect";
import { Kdf } from "effect/crypto";
import { filesSetting } from "../src/EnvFiles.ts";
import {
  anyRestoreVariable,
  fingerprintVariable,
  keyVariable,
  restoresFrom,
} from "../src/Restore.ts";

const keyring: Keyring = [
  { version: 1, state: "reading" },
  { version: 2, state: "sealing" },
];

const key = "5a".repeat(32);
const other = "a5".repeat(32);

const fingerprintOf = (text: string) =>
  Effect.runPromise(
    SecretsKeyFingerprint.of(
      Redacted.make(Option.getOrThrow(SecretsKeyValue.decode(text))),
    ).pipe(Effect.provide(Kdf.layerWebCrypto)),
  );

const restore = (env: Record<string, string>) =>
  Effect.runPromiseExit(restoresFrom(env, keyring));

/** Why a run was stopped, as it would print it. */
const reason = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";

describe("a restore", () => {
  test("is nothing when no variable of one is set", async () => {
    const exit = await restore({ DURABLEHOOKS_SECRETS_KEY: key });
    expect(Exit.isSuccess(exit) && exit.value.size).toBe(0);
  });

  test("takes a key whose fingerprint is the one given, however it is spaced", async () => {
    const printed = await fingerprintOf(key);
    const spaced = `${printed.slice(0, 8).toUpperCase()} ${printed.slice(8)}`;
    const exit = await restore({
      [keyVariable(2)]: key.toUpperCase(),
      [fingerprintVariable(2)]: spaced,
    });

    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) {
      expect([...exit.value.keys()]).toEqual([2]);
      expect(Redacted.value(exit.value.get(2) ?? Redacted.make(""))).toBe(key);
    }
  });

  test("stops on anything in doubt, naming the variable and never the key", async () => {
    const printed = await fingerprintOf(key);
    const cases: ReadonlyArray<[string, Record<string, string>, string]> = [
      [
        "another key's fingerprint",
        { [keyVariable(1)]: other, [fingerprintVariable(1)]: printed },
        "does not have the fingerprint",
      ],
      [
        "a key that is not one",
        { [keyVariable(1)]: key.slice(2), [fingerprintVariable(1)]: printed },
        "is not a key",
      ],
      [
        "a key without its fingerprint",
        { [keyVariable(1)]: key },
        fingerprintVariable(1),
      ],
      [
        "a fingerprint without its key",
        { [fingerprintVariable(1)]: printed },
        keyVariable(1),
      ],
      [
        "a version the keyring does not have",
        { [keyVariable(3)]: key, [fingerprintVariable(3)]: printed },
        "version 3",
      ],
    ];
    for (const [what, env, says] of cases) {
      const exit = await restore(env);
      expect([what, Exit.isFailure(exit)]).toEqual([what, true]);
      const text = reason(exit);
      expect([what, text.includes(says)]).toEqual([what, true]);
      expect([what, text.includes("Nothing was changed")]).toEqual([
        what,
        true,
      ]);
      expect([what, text.includes(key), text.includes(other)]).toEqual([
        what,
        false,
        false,
      ]);
    }
  });
});

describe("the .env files that set a variable", () => {
  test("are found by the variable's name, set or exported", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-env-"));
    try {
      writeFileSync(join(root, ".env"), "OTHER=1\n");
      writeFileSync(
        join(root, ".env.local"),
        `# a comment\nexport ${keyVariable(1)}=${key}\n`,
      );
      writeFileSync(
        join(root, ".env.production"),
        "DURABLEHOOKS_OPERATORS = someone@example.test\n",
      );
      writeFileSync(join(root, "env.txt"), `${keyVariable(2)}=${key}\n`);

      expect(filesSetting(root, anyRestoreVariable)).toEqual([".env.local"]);
      expect(filesSetting(root, /^DURABLEHOOKS_OPERATORS$/)).toEqual([
        ".env.production",
      ]);
      expect(filesSetting(root, /^NOTHING$/)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
