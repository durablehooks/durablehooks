/**
 * One version of the secrets key as a running Worker reads it: once, from
 * its binding,
 * the first time it is needed, and then kept for as long as what made the
 * cache lives: for the environment object, the instance. It changes only
 * if someone replaces it in the Secrets Store, which nothing does
 * (replacing it makes every stored secret unreadable).
 *
 * Only a finished answer is kept: a key read and checked. A read in flight
 * is never shared between requests (workerd does not let one request
 * finish I/O another started), so two calls that find nothing kept each
 * read it, and both keep the same value. A read that fails, or finds text
 * that is not a key, is never kept: the call fails with
 * `SecretsKeyUnavailable`, which says to try again, and the next call reads
 * again. It never becomes "no key".
 */
import { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import { Effect, Option, Redacted, Ref } from "effect";
import * as SecretsKeyValue from "./SecretsKeyValue.ts";

/**
 * The key's bytes, from `read`, kept once one read gives a key. `secretName`
 * is the name its failures say: a version's secret name, never its text.
 */
export const make = <E>(
  secretName: string,
  read: Effect.Effect<string, E>,
): Effect.Effect<
  Effect.Effect<Redacted.Redacted<Uint8Array>, SecretsKeyUnavailable>
> =>
  Effect.map(Ref.make(Option.none<Redacted.Redacted<Uint8Array>>()), (kept) =>
    Effect.gen(function* () {
      const found = yield* Ref.get(kept);
      if (Option.isSome(found)) {
        return found.value;
      }
      const text = yield* read.pipe(
        Effect.tapError((cause) =>
          Effect.logError(`could not read ${secretName}`, cause),
        ),
        Effect.mapError(
          () =>
            new SecretsKeyUnavailable({
              message: `${secretName} could not be read from the Secrets Store.`,
            }),
        ),
      );
      const bytes = SecretsKeyValue.decode(text);
      if (Option.isNone(bytes)) {
        // Said without the text, which is the key or something near it.
        yield* Effect.logError(
          `${secretName} is not 32 bytes written in hexadecimal`,
        );
        return yield* new SecretsKeyUnavailable({
          message: `${secretName} in the Secrets Store is not a key.`,
        });
      }
      const key = Redacted.make(bytes.value);
      yield* Ref.set(kept, Option.some(key));
      return key;
    }).pipe(Effect.withSpan("SecretsKey.read")),
  );
