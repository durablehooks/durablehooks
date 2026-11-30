/**
 * A secret a signature is made or checked with: a provider's, which a
 * person sets, or a destination's, which Durablehooks makes.
 *
 * It is `Redacted` from the moment it is read, so it prints as
 * `<redacted>` in a log, a span or an error. What a person is shown in its
 * place is its last four characters, as Cloudflare shows a secret; of a
 * short one, fewer, so the shown part is never most of it.
 *
 * Ours are `whsec_` and the base64 of 32 random bytes: the form Standard
 * Webhooks libraries take, so a destination checks our signature with any
 * of them.
 */
import { Effect, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Base64 } from "effect/encoding";

export type SigningSecret = Redacted.Redacted<string>;

/**
 * A secret as it is given: some text, kept redacted. Never encoded to
 * JSON, so it cannot leave in an answer by mistake.
 */
export const SigningSecret = Schema.Redacted(Schema.NonEmptyString, {
  disallowJsonEncode: true,
});

/** A secret from its text. */
export const make = (text: string): SigningSecret => Redacted.make(text);

/**
 * What is shown in a secret's place: its last four characters, or of a
 * secret shorter than sixteen, a quarter of it.
 */
export const lastFour = (secret: SigningSecret): string => {
  const text = Redacted.value(secret);
  const shown = Math.min(4, Math.floor(text.length / 4));
  return shown === 0 ? "" : text.slice(-shown);
};

/** The prefix our secrets carry, as Standard Webhooks' do. */
export const prefix = "whsec_";

/** How many random bytes one of ours is made from. */
export const randomBytes = 32;

/** A new secret of ours: `whsec_` and the base64 of 32 random bytes. */
export const generate = Effect.fn("SigningSecret.generate")(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(randomBytes);
  return make(`${prefix}${Base64.encode(bytes)}`);
});
