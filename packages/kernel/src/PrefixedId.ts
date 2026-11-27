/**
 * Identifiers of the form `<prefix>_<ULID>`, such as
 * `req_01JDK3V8Q2Z5X7W9B4N6M0R1TC`.
 *
 * The prefix says what kind of thing an identifier names, so one pasted into
 * a log or a command line explains itself. The ULID half sorts by creation
 * time, so the primary key order of a table is also its time order: listing
 * newest first needs no second index, and a page boundary is just an
 * identifier.
 */
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

/** Crockford base32, as ULIDs are written: no I, L, O or U. */
const ulidPattern = "[0-9A-HJKMNP-TV-Z]{26}";

/**
 * The two halves of one kind of identifier: the Schema of its text, to brand,
 * and a generator for the branded Schema.
 *
 * **Example** (Defining an identifier)
 *
 * ```ts
 * const prefixed = PrefixedId.prefix("req")
 *
 * export const RequestId = prefixed.schema.pipe(Schema.brand("RequestId"))
 * export type RequestId = typeof RequestId.Type
 * export const generate = prefixed.generate(RequestId)
 * ```
 */
export const prefix = <const Prefix extends string>(prefix: Prefix) => {
  const schema = Schema.String.check(
    Schema.isPattern(new RegExp(`^${prefix}_${ulidPattern}$`), {
      message: `Expected "${prefix}_" followed by a ULID`,
    }),
  );

  /**
   * A new identifier of the branded kind. Its time comes from the `Clock`, so
   * tests control it, and identifiers made in the same millisecond still sort
   * in the order they were made.
   */
  const generate = <Id extends string>(branded: {
    readonly make: (text: string) => Id;
  }): Effect.Effect<Id, never, SecureRandom.SecureRandom> =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const ulid = yield* random.ulid;
      return branded.make(`${prefix}_${ulid}`);
    });

  return { schema, generate } as const;
};
