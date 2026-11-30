/**
 * The crypto a Worker has (`Mac`, `Digest`, `Aead`, `Kdf`, `SecureRandom`
 * from `effect/crypto`), answered at once, for tests that move a
 * `TestClock`.
 *
 * WebCrypto makes a digest or an HMAC on threads of its own, in real time,
 * so a test that steps the clock while one is being made sees an answer
 * that depends on the machine. These give the same bytes WebCrypto would,
 * computed synchronously with `node:crypto`, so nothing a test runs waits
 * on anything but the clock. Random bytes come from `getRandomValues`,
 * which is synchronous already.
 *
 * Tests only: a Worker has no `node:crypto`, and runs on WebCrypto.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
} from "node:crypto";
import { Effect, Layer } from "effect";
import { Aead, Digest, Kdf, Mac, SecureRandom } from "effect/crypto";

const nodeHash: Record<Digest.Algorithm["name"], string> = {
  MD5: "md5",
  "SHA-1": "sha1",
  "SHA-256": "sha256",
  "SHA-384": "sha384",
  "SHA-512": "sha512",
};

const hashed = (algorithm: Digest.Algorithm, data: Uint8Array): Uint8Array =>
  new Uint8Array(createHash(nodeHash[algorithm.name]).update(data).digest());

const DigestAtOnce = Layer.succeed(
  Digest.Digest,
  Digest.Digest.of({
    digest: (algorithm, data) => Effect.sync(() => hashed(algorithm, data)),
    digestHex: (algorithm, data) =>
      Effect.sync(() =>
        createHash(nodeHash[algorithm.name]).update(data).digest("hex"),
      ),
  }),
);

/**
 * `Mac` on `createHmac`, which `Mac.layerWebCryptoWith` uses for every key
 * built from bytes, and `SecureRandom`, which it generates keys from.
 */
const MacAtOnce = Mac.layerWebCryptoWith({
  hmac: (hash, key, data) =>
    new Uint8Array(createHmac(nodeHash[hash], key).update(data).digest()),
}).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

/** The 16-byte tag AES-GCM appends, as WebCrypto lays it out. */
const tagLength = 16;

/**
 * AES-256-GCM on `createCipheriv`, run by `Aead.layerWebCryptoWith` for
 * every key built from bytes: `ciphertext‖tag`, as WebCrypto gives it, and
 * `undefined` for a tag that does not match.
 */
const aes256Gcm: Aead.Implementation = {
  encrypt: (key, nonce, plaintext, aad) => {
    const cipher = createCipheriv("aes-256-gcm", key, nonce, {
      authTagLength: tagLength,
    });
    cipher.setAAD(aad);
    return new Uint8Array(
      Buffer.concat([
        cipher.update(plaintext),
        cipher.final(),
        cipher.getAuthTag(),
      ]),
    );
  },
  decrypt: (key, nonce, sealed, aad) => {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, {
      authTagLength: tagLength,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - tagLength));
    try {
      return new Uint8Array(
        Buffer.concat([
          decipher.update(sealed.subarray(0, sealed.length - tagLength)),
          decipher.final(),
        ]),
      );
    } catch {
      return undefined;
    }
  },
};

const AeadAtOnce = Aead.layerWebCryptoWith({
  implementations: { aes256Gcm },
}).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const nodeKdfHash = (algorithm: Kdf.Algorithm): string => {
  if (algorithm._tag !== "Hkdf") {
    throw new Error(
      `CryptoAtOnce derives with HKDF only, not ${algorithm.name}`,
    );
  }
  return nodeHash[algorithm.hash.name];
};

/** HKDF on `hkdfSync`; the other algorithms are not used by the code. */
const KdfAtOnce = Layer.succeed(
  Kdf.Kdf,
  Kdf.Kdf.of({
    derive: (algorithm, secret, options) =>
      Effect.sync(
        () =>
          new Uint8Array(
            hkdfSync(
              nodeKdfHash(algorithm),
              secret,
              options.salt,
              options.info ?? new Uint8Array(),
              options.length,
            ),
          ),
      ),
  }),
);

/** `Mac`, `Digest`, `Aead`, `Kdf` and `SecureRandom`, none of which waits. */
export const CryptoAtOnce = Layer.mergeAll(
  DigestAtOnce,
  MacAtOnce,
  AeadAtOnce,
  KdfAtOnce,
);
