/**
 * The secrets key as a running Worker reads it: once, then kept; a read
 * that fails, or finds text that is not a key, is a typed failure that
 * says to try again, is never kept, and never says what the text was.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted, Ref } from "effect";
import { TestConsole } from "effect/testing";
import * as CachedSecretsKey from "../src/CachedSecretsKey.ts";

const key = "ab".repeat(32);

/** A secret whose text and readability a test sets, counting its reads. */
const secret = Effect.gen(function* () {
  const text = yield* Ref.make(key);
  const readable = yield* Ref.make(true);
  const reads = yield* Ref.make(0);
  const read = Effect.gen(function* () {
    yield* Ref.update(reads, (n) => n + 1);
    if (!(yield* Ref.get(readable))) {
      return yield* Effect.fail("the secret could not be read");
    }
    return yield* Ref.get(text);
  });
  return { text, readable, reads, read };
});

describe("CachedSecretsKey", () => {
  it.effect("reads the key once, as bytes, and keeps it", () =>
    Effect.gen(function* () {
      const { text, reads, read } = yield* secret;
      const readKey = yield* CachedSecretsKey.make(
        "DURABLEHOOKS_SECRETS_KEY_2",
        read,
      );

      const first = yield* readKey;
      yield* Ref.set(text, "cd".repeat(32));
      const second = yield* readKey;

      expect(Redacted.value(first)).toEqual(new Uint8Array(32).fill(0xab));
      expect(second).toBe(first);
      expect(yield* Ref.get(reads)).toBe(1);
      expect(Redacted.isRedacted(first)).toBe(true);
    }),
  );

  it.effect(
    "a read that fails is SecretsKeyUnavailable, kept by nobody, and read again next time",
    () =>
      Effect.gen(function* () {
        const { readable, reads, read } = yield* secret;
        const readKey = yield* CachedSecretsKey.make(
          "DURABLEHOOKS_SECRETS_KEY_2",
          read,
        );
        yield* Ref.set(readable, false);

        const failed = yield* readKey.pipe(Effect.flip);
        yield* Ref.set(readable, true);
        const read2 = yield* readKey;

        expect(failed._tag).toBe("SecretsKeyUnavailable");
        expect(Redacted.value(read2).length).toBe(32);
        expect(yield* Ref.get(reads)).toBe(2);
      }),
  );

  it.effect(
    "text that is not 32 bytes in hexadecimal is not a key, and is not logged",
    () =>
      Effect.gen(function* () {
        const { text, reads, read } = yield* secret;
        const readKey = yield* CachedSecretsKey.make(
          "DURABLEHOOKS_SECRETS_KEY_2",
          read,
        );

        for (const wrong of [
          "",
          "ab".repeat(31),
          "zz".repeat(32),
          "ab".repeat(33),
        ]) {
          yield* Ref.set(text, wrong);
          const failed = yield* readKey.pipe(Effect.flip);
          expect(failed._tag).toBe("SecretsKeyUnavailable");
          expect(failed.message).not.toContain("abab");
          // Named by the version's secret, never by what it holds.
          expect(failed.message).toContain("DURABLEHOOKS_SECRETS_KEY_2");
        }
        const logs = (yield* TestConsole.errorLines).join("\n");
        expect(logs).not.toContain("abab");
        expect(logs).not.toContain("zzzz");
        expect(yield* Ref.get(reads)).toBe(4);
      }),
  );
});
