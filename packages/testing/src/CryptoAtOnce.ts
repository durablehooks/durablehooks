/**
 * The crypto a Worker has (`Mac`, `Digest`, `SecureRandom` from
 * `effect/crypto`), answered at once, for tests that move a `TestClock`.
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
import { createHash, createHmac } from "node:crypto";
import { Effect, Layer } from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";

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

/** `Mac`, `Digest` and `SecureRandom`, none of which waits. */
export const CryptoAtOnce = Layer.mergeAll(DigestAtOnce, MacAtOnce);
