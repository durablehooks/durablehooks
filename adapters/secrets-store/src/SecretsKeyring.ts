/**
 * The keyring: every version of the secrets key there is, as data, each in
 * one of three states. It is the one list. The environment Worker binds
 * from it (`SecretsKeySecret`), the cipher seals and opens by it
 * (`AeadCipher`), and the bootstrap stack keeps a key and a Secrets Store
 * secret for each of its lines (`bootstrap/src/SecretsKey.ts`). Nothing
 * else names a version.
 *
 * - `sealing`: exactly one. Bound to the environment Worker; every secret
 *   stored from now on is encrypted with it.
 * - `reading`: bound; secrets stored under it still decrypt, and nothing
 *   new is encrypted with it.
 * - `retiring`: not bound. The bootstrap still declares it, but as one a
 *   later run may delete: its removal policy is written to the bootstrap's
 *   state by the run that sees it retiring, and only the run after that,
 *   with its line gone, deletes it.
 *
 * **Rotating the key** (docs/signatures.md, "The secrets key's life"):
 *
 * 1. Add version 2, as `reading`, or straight away as `sealing` with 1
 *    made `reading`. A version is a number never used before: never give a
 *    retired version's number to a new key, since a row still sealed under
 *    the old one would then be read with the wrong key.
 * 2. Run the bootstrap from the branch before merging it
 *    (`bun run bootstrap`), so the account has the new key before a deploy
 *    looks it up, and take the offline copy (`bun run bootstrap:key`).
 * 3. Merge and deploy. With 2 `reading` and 1 still `sealing`, deploy once
 *    more after making 2 `sealing`, so every Worker already reads 2 when
 *    the first one seals with it.
 * 4. Run the re-encryption over every environment (the environment
 *    object's `resealSecrets`), until each answers nothing left to do and
 *    nothing unreadable.
 * 5. Mark 1 `retiring`, run the bootstrap, deploy.
 * 6. Delete its line, and run the bootstrap again, which deletes the old
 *    key's secret and the key it kept.
 *
 * A local stack may be given another keyring through
 * `DURABLEHOOKS_SECRETS_KEYRING` (`fromSetting`), so a test can run two
 * keys and move the sealing one. `alchemy.run.ts` refuses it on any stage
 * that is not local: a deployed Worker binds the keyring in this file.
 */
import { Schema, SchemaGetter } from "effect";

/** What a version is for now. */
export const KeyState = Schema.Literals(["sealing", "reading", "retiring"]);
export type KeyState = typeof KeyState.Type;

/** One line of the keyring: a version of the key and its state. */
export const KeyLine = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  state: KeyState,
});
export type KeyLine = typeof KeyLine.Type;

/** Every version once, and exactly one sealing. */
const wellFormed = Schema.makeFilter((lines: ReadonlyArray<KeyLine>) => {
  const seen = new Set<number>();
  for (const line of lines) {
    if (seen.has(line.version)) {
      return `version ${line.version} is listed twice`;
    }
    seen.add(line.version);
  }
  const sealing = lines.filter((line) => line.state === "sealing").length;
  return sealing === 1 ? true : `exactly one version seals, and ${sealing} do`;
});

/** A keyring, checked. */
export const Keyring = Schema.Array(KeyLine).check(wellFormed);
export type Keyring = typeof Keyring.Type;

/**
 * The keyring as the override writes it: `<version>:<state>`, separated by
 * commas, such as `1:reading,2:sealing`.
 */
export const KeyringFromString = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Array(
      Schema.String.pipe(
        Schema.decodeTo(
          Schema.Struct({
            version: Schema.NumberFromString,
            state: Schema.String,
          }),
          {
            decode: SchemaGetter.transform((text: string) => {
              const [version = "", state = ""] = text.split(":");
              return { version: version.trim(), state: state.trim() };
            }),
            encode: SchemaGetter.transform(
              (line: { readonly version: string; readonly state: string }) =>
                `${line.version}:${line.state}`,
            ),
          },
        ),
      ),
    ),
    {
      decode: SchemaGetter.transform((text: string) =>
        text
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part !== ""),
      ),
      encode: SchemaGetter.transform((parts: ReadonlyArray<string>) =>
        parts.join(","),
      ),
    },
  ),
  Schema.decodeTo(Keyring),
);

/** The setting a local stack's keyring may be given in. */
export const setting = "DURABLEHOOKS_SECRETS_KEYRING";

/**
 * The keyring. Change it only as the comment above says: a line deleted
 * before its version was retired, or a version reused, loses secrets.
 */
export const keyring: Keyring = Schema.decodeUnknownSync(Keyring)([
  { version: 1, state: "sealing" },
]);

/** The version every secret is now encrypted with. */
export const sealingOf = (lines: Keyring): number => {
  const sealing = lines.find((line) => line.state === "sealing");
  if (sealing === undefined) {
    // `Keyring` refuses a keyring without one.
    throw new Error("A keyring has no sealing version.");
  }
  return sealing.version;
};

/** The versions the environment Worker binds: all but those retiring. */
export const boundOf = (lines: Keyring): ReadonlyArray<number> =>
  lines
    .filter((line) => line.state !== "retiring")
    .map((line) => line.version)
    .sort((a, b) => a - b);
