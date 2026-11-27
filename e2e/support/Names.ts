/**
 * Fresh names for one test: a stage, an environment identifier, a receiver.
 *
 * An environment identifier is written the way the documentation gives it,
 * `env_` and a ULID (26 characters of Crockford's base32), and made here
 * rather than with Durablehooks's own generator, which this package does not
 * import. On a stack with sign-in off, any well-formed identifier is an
 * environment, so a journey that makes its own never shares data.
 */
import { Effect, Random } from "effect";

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const lower = "abcdefghijklmnopqrstuvwxyz0123456789";

const pick = (alphabet: string, length: number) =>
  Effect.map(
    // Both bounds are included.
    Effect.forEach(Array.from({ length }), () =>
      Random.nextIntBetween(0, alphabet.length - 1),
    ),
    (indexes) => indexes.map((index) => alphabet[index]).join(""),
  );

/** A word of lower-case letters and digits, for names people read. */
export const word = (length = 8) => pick(lower, length);

/** An environment identifier nobody has used. */
export const environment = Effect.gen(function* () {
  // A ULID's first character is at most 7: its time fits in 48 bits.
  const first = yield* pick("01234567", 1);
  return `env_${first}${yield* pick(crockford, 25)}`;
});

/** A receiver's name, saying what it is for. */
export const receiver = (purpose: string) =>
  Effect.map(word(6), (suffix) => `${purpose}-${suffix}`);
