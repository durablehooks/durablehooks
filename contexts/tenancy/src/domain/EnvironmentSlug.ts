/**
 * The name an environment goes by in its ingest address:
 * `/in/<slug>/<source>`.
 *
 * It is random and long enough not to be guessed or enumerated, so the
 * address can be handed to a sender without exposing the environment's
 * identifier. It is not a secret: whoever has it can send the environment
 * webhooks, and nothing more.
 */
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

/** Crockford base32 in lower case: 32 symbols, so 5 bits each. */
const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

/** 12 symbols of 5 bits: 60 bits. */
export const length = 12;

export const EnvironmentSlug = Schema.String.check(
  Schema.isPattern(new RegExp(`^[${alphabet}]{${length}}$`), {
    message: `Expected ${length} characters of lower-case base32`,
  }),
).pipe(Schema.brand("EnvironmentSlug"));
export type EnvironmentSlug = typeof EnvironmentSlug.Type;

export const generate: Effect.Effect<
  EnvironmentSlug,
  never,
  SecureRandom.SecureRandom
> = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(length);
  // 256 is a multiple of 32, so taking a byte modulo 32 favours no symbol.
  const text = Array.from(bytes, (byte) => alphabet.charAt(byte % 32)).join("");
  return EnvironmentSlug.make(text);
});
