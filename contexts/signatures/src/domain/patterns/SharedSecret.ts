/**
 * What the token and basic patterns share: a secret the sender sends as
 * it is, rather than a signature made with it.
 *
 * Such a secret is compared with what arrived without saying, by how long
 * the comparison took, how much of it was right or how long it is: the
 * HMAC of each under the secret, always the same length, is compared in
 * constant time (`Mac.timingSafeEqual`). A comparison of the texts
 * themselves would end at the first difference, or at a length that
 * differs.
 */
import { Effect, Redacted, Result } from "effect";
import { Mac } from "effect/crypto";
import type { Key } from "../Key.ts";
import { KeyLabel, type Standing } from "../KeyLabel.ts";
import { InvalidSecret } from "../Pattern.ts";
import * as SigningSecret from "../SigningSecret.ts";

const encoder = new TextEncoder();

/** A key of a secret's text, as UTF-8: refused if it is empty. */
export const textKey = (
  secret: SigningSecret.SigningSecret,
  standing: Standing,
): Result.Result<Key, InvalidSecret> => {
  const bytes = encoder.encode(Redacted.value(secret));
  return bytes.length === 0
    ? Result.fail(new InvalidSecret({ message: "The secret is empty." }))
    : Result.succeed(labelled(secret, standing, bytes));
};

/** A key of `bytes`, named for the secret they came from. */
export const labelled = (
  secret: SigningSecret.SigningSecret,
  standing: Standing,
  bytes: Uint8Array,
): Key => ({
  label: new KeyLabel({ lastFour: SigningSecret.lastFour(secret), standing }),
  bytes: Redacted.make(bytes),
});

/** A Mac key of a key's bytes; a key is never empty, so this cannot fail. */
export const macKey = (algorithm: Mac.Algorithm, key: Key) =>
  Mac.key(algorithm, Redacted.value(key.bytes)).pipe(Effect.orDie);

/**
 * Whether `presented` is exactly the key's bytes, in constant time: the
 * HMAC under the key of each, compared. (Not HMACs under two keys: HMAC
 * pads a short key with zeros, so `abc` and `abc\0` would be one key.)
 */
export const matches = Effect.fnUntraced(function* (
  presented: Uint8Array,
  key: Key,
) {
  const mac = yield* Mac.Mac;
  const under = yield* macKey(Mac.hmacSha256, key);
  const [want, got] = yield* Effect.all([
    mac.sign(under, Redacted.value(key.bytes)),
    mac.sign(under, presented),
  ]).pipe(Effect.orDie);
  return Mac.timingSafeEqual(want, got);
});

/** The first key `presented` is, in the order given. */
export const firstMatching = Effect.fnUntraced(function* (
  presented: Uint8Array,
  keys: ReadonlyArray<Key>,
) {
  for (const key of keys) {
    if (yield* matches(presented, key)) {
      return key;
    }
  }
  return undefined;
});
