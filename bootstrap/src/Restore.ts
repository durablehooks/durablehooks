/**
 * A restore: the secrets keys given back to the bootstrap from their
 * offline copies (`bun run bootstrap:key` printed them), for a run after
 * the bootstrap's state, the account's Secrets Store, or both, lost them
 * (docs/signatures.md, "Restoring").
 *
 * Each version is given in two variables of the shell the bootstrap runs
 * in, never a file: `DURABLEHOOKS_RESTORE_SECRETS_KEY_<version>`, the key
 * as the copy has it (64 hexadecimal characters), and
 * `DURABLEHOOKS_RESTORE_SECRETS_KEY_<version>_FINGERPRINT`, the fingerprint
 * saved beside it. Both are checked before anything is planned, and any
 * doubt stops the run having changed nothing: a key that is not a key, a
 * fingerprint that is not the key's (a copy pasted wrong, or the copy of
 * another version), one given without the other, or a version the keyring
 * does not have. What stops a run names the version and the variable,
 * never the key.
 */
import * as SecretsKeyFingerprint from "@durablehooks/secrets-store/SecretsKeyFingerprint";
import type { Keyring } from "@durablehooks/secrets-store/SecretsKeyring";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import { Effect, Option, Redacted } from "effect";
import { Kdf } from "effect/crypto";

/** The variable a version's key is given back in. */
export const keyVariable = (version: number) =>
  `DURABLEHOOKS_RESTORE_SECRETS_KEY_${version}`;

/** The variable its fingerprint is given in. */
export const fingerprintVariable = (version: number) =>
  `${keyVariable(version)}_FINGERPRINT`;

/** Any variable of a restore, of any version. */
export const anyRestoreVariable =
  /^DURABLEHOOKS_RESTORE_SECRETS_KEY_(\d+)(_FINGERPRINT)?$/;

/** Why a run was stopped, as the lines it prints. */
const stopped = (lines: ReadonlyArray<string>) =>
  Effect.die(
    new Error(
      [
        ...lines,
        'Nothing was changed. See "Restoring" in docs/signatures.md.',
      ].join("\n"),
    ),
  );

/**
 * The keys to restore, by version, from the variables in `env`, each
 * checked against its fingerprint. None when no variable of a restore is
 * set. Dies, before anything is planned, on anything in doubt.
 */
export const restoresFrom = (
  env: Readonly<Record<string, string | undefined>>,
  keyring: Keyring,
) =>
  Effect.gen(function* () {
    const versions = new Set(keyring.map((line) => line.version));
    const asked = new Set<number>();
    for (const [name, value] of Object.entries(env)) {
      const match = anyRestoreVariable.exec(name);
      if (match === null || value === undefined || value.trim() === "") {
        continue;
      }
      const version = Number(match[1]);
      if (!versions.has(version)) {
        return yield* stopped([
          `${name} gives a key for version ${version}, which the keyring does not have (adapters/secrets-store/src/SecretsKeyring.ts).`,
          "A key is restored only for a version the keyring lists. Unset it, or add its line, and run the bootstrap again.",
        ]);
      }
      asked.add(version);
    }

    const restores = new Map<number, Redacted.Redacted<string>>();
    for (const version of [...asked].sort((a, b) => a - b)) {
      const key = (env[keyVariable(version)] ?? "").trim();
      const given = SecretsKeyFingerprint.normalize(
        env[fingerprintVariable(version)] ?? "",
      );
      if (key === "") {
        return yield* stopped([
          `${fingerprintVariable(version)} is set without ${keyVariable(version)}: give the key with its fingerprint.`,
        ]);
      }
      if (given === "") {
        return yield* stopped([
          `${keyVariable(version)} is set without ${fingerprintVariable(version)}: give the fingerprint saved with the key, so the copy can be checked before it is written.`,
        ]);
      }
      const bytes = SecretsKeyValue.decode(key);
      if (Option.isNone(bytes)) {
        // Said without the text, which is the key or something near it.
        return yield* stopped([
          `${keyVariable(version)} is not a key: a key is 32 bytes written in hexadecimal, 64 characters, as bun run bootstrap:key prints it.`,
        ]);
      }
      const fingerprint = yield* SecretsKeyFingerprint.of(
        Redacted.make(bytes.value),
      ).pipe(Effect.provide(Kdf.layerWebCrypto));
      if (fingerprint !== given) {
        return yield* stopped([
          `The key in ${keyVariable(version)} does not have the fingerprint in ${fingerprintVariable(version)}.`,
          "The copy was pasted wrong, or is another version's. Check both against the offline copy.",
        ]);
      }
      restores.set(version, Redacted.make(key.toLowerCase()));
    }
    const answered: ReadonlyMap<number, Redacted.Redacted<string>> = restores;
    return answered;
  });
