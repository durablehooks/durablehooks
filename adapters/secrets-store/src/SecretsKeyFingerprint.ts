/**
 * A secrets key's fingerprint: 16 hexadecimal characters that say which
 * key it is without saying anything of the key. It is how someone checks
 * an offline copy (`bun run bootstrap:key`) against the key a running
 * Worker actually read (the environment object's `secretsKeys`), and how a
 * restore checks the copy it is given before writing it anywhere.
 *
 * It is 8 bytes of HKDF-SHA256 over the key, with a salt and an `info` of
 * its own. HKDF's output is a pseudorandom function of the key, so it
 * reveals nothing useful of it (finding a 32-byte random key from 8 bytes
 * of output is a search of 2^256), and the salt and `info` differ from
 * those the cipher derives environments' keys with (`AeadCipher`), so a
 * fingerprint is never a prefix of any key used to encrypt, and no
 * derived key is ever shown. The fingerprint is the same wherever it is
 * computed: a Worker and a Bun script both run it on WebCrypto.
 */
import { Effect, Redacted } from "effect";
import { Kdf } from "effect/crypto";
import { Hex } from "effect/encoding";

const utf8 = new TextEncoder();

/** The salt and `info` of a fingerprint: those of no other derivation. */
const salt = utf8.encode("durablehooks/secrets-key-fingerprint");
const info = utf8.encode("durablehooks secrets key fingerprint");

/** How many bytes a fingerprint is, before it is written in hexadecimal. */
const bytes = 8;

/** The key's fingerprint, in lower-case hexadecimal. */
export const of = (key: Redacted.Redacted<Uint8Array>) =>
  Effect.gen(function* () {
    const kdf = yield* Kdf.Kdf;
    const derived = yield* kdf
      .derive(Kdf.hkdfSha256, Redacted.value(key), {
        salt,
        info,
        length: bytes,
      })
      // A fixed length from a 32-byte input cannot be refused.
      .pipe(Effect.orDie);
    return Hex.encode(derived);
  });

/** A fingerprint as a person may type it back: spaces and case ignored. */
export const normalize = (text: string): string =>
  text.replaceAll(/\s+/g, "").toLowerCase();
