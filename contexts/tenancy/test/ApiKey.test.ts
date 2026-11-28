/** The rules of API keys that need no database to check. */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import * as ApiKey from "../src/domain/ApiKey.ts";

const Crypto = Layer.mergeAll(
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto,
);

const at = DateTime.makeUnsafe("2026-11-27T12:00:00Z");
const later = (duration: Parameters<typeof DateTime.addDuration>[1]) =>
  DateTime.addDuration(at, duration);

const issue = Effect.gen(function* () {
  const secret = yield* ApiKey.generateSecret;
  const key = ApiKey.ApiKey.issue({
    id: yield* ApiKey.generateId,
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    name: "ci",
    secret,
    at,
  });
  return { key, secret };
});

describe("ApiKey", () => {
  it.effect("a secret is recognisable, long, and different every time", () =>
    Effect.gen(function* () {
      const first = Redacted.value(yield* ApiKey.generateSecret);
      const second = Redacted.value(yield* ApiKey.generateSecret);

      expect(first).toMatch(/^dh_[A-Za-z0-9_-]{43}$/);
      expect(ApiKey.isSecret(first)).toBe(true);
      expect(ApiKey.isSecret("a-session-token")).toBe(false);
      expect(first).not.toBe(second);
    }).pipe(Effect.provide(Crypto)),
  );

  it.effect("a secret is stored as its SHA-256, never as itself", () =>
    Effect.gen(function* () {
      const secret = Redacted.make("dh_example");

      const hash = yield* ApiKey.hashSecret(secret);

      expect(hash).toBe(
        "b09788ab0bf37166b1925d5e6f44bd81366a026090ee58cd291265b5baef91d2",
      );
      expect(yield* ApiKey.hashSecret(secret)).toBe(hash);
    }).pipe(Effect.provide(Crypto)),
  );

  it.effect("a key keeps only the start of its secret", () =>
    Effect.gen(function* () {
      const { key, secret } = yield* issue;

      expect(key.hint).toBe(Redacted.value(secret).slice(0, 9));
      expect(JSON.stringify(key)).not.toContain(Redacted.value(secret));
      expect(key.isRevoked).toBe(false);
      expect(key.lastUsedAt).toBeNull();
    }).pipe(Effect.provide(Crypto)),
  );

  it.effect("a use is worth recording once a minute", () =>
    Effect.gen(function* () {
      const { key } = yield* issue;
      const used = new ApiKey.ApiKey({ ...key, lastUsedAt: at });

      expect(key.shouldRecordUse(at)).toBe(true);
      expect(used.shouldRecordUse(later("59 seconds"))).toBe(false);
      expect(used.shouldRecordUse(later("1 minute"))).toBe(true);
    }).pipe(Effect.provide(Crypto)),
  );
});
