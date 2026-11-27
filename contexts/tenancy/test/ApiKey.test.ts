/** The rules of API keys and slugs that need no database to check. */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import * as ApiKey from "../src/domain/ApiKey.ts";
import * as EnvironmentSlug from "../src/domain/EnvironmentSlug.ts";
import { DisplayName } from "../src/domain/Workspace.ts";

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
      const used = key.used(at);

      expect(key.shouldRecordUse(at)).toBe(true);
      expect(used.shouldRecordUse(later("59 seconds"))).toBe(false);
      expect(used.shouldRecordUse(later("1 minute"))).toBe(true);
    }).pipe(Effect.provide(Crypto)),
  );

  it.effect("revoking twice keeps the first time", () =>
    Effect.gen(function* () {
      const { key } = yield* issue;

      const revoked = key.revoked(at).revoked(later("1 hour"));

      expect(revoked.isRevoked).toBe(true);
      expect(revoked.revokedAt).toEqual(at);
    }).pipe(Effect.provide(Crypto)),
  );
});

describe("EnvironmentSlug", () => {
  it.effect("is 12 characters of lower-case base32, new every time", () =>
    Effect.gen(function* () {
      const slugs = yield* Effect.all(
        Array.from({ length: 50 }, () => EnvironmentSlug.generate),
      );

      for (const slug of slugs) {
        expect(slug).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
      }
      expect(new Set(slugs).size).toBe(slugs.length);
    }).pipe(Effect.provide(Crypto)),
  );
});

describe("DisplayName", () => {
  const decode = Schema.decodeUnknownOption(DisplayName);

  it.effect("is 1 to 64 characters with no space at either end", () =>
    Effect.sync(() => {
      for (const name of ["a", "ci pipeline", "x".repeat(64)]) {
        expect(Option.isSome(decode(name))).toBe(true);
      }
      for (const name of ["", " ", " ci", "ci ", "x".repeat(65)]) {
        expect(Option.isNone(decode(name))).toBe(true);
      }
    }),
  );
});
