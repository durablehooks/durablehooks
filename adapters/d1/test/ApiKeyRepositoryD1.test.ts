/**
 * A key's use and its revocation, stored on their own: whatever order two
 * Workers write them in, a revoked key stays revoked, and keeps the time it
 * was first revoked.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { DateTime, Effect, Layer, Option, Redacted } from "effect";
import * as ApiKeyRepositoryD1 from "../src/ApiKeyRepositoryD1.ts";
import { TestDatabase } from "./support.ts";

const Repository = ApiKeyRepositoryD1.layer.pipe(Layer.provide(TestDatabase));

const at = DateTime.makeUnsafe("2026-11-27T12:00:00Z");
const later = (minutes: number) => DateTime.add(at, { minutes });

/** A key as it was issued, never used and not revoked, stored. */
const stored = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const key = ApiKey.issue({
    id: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    name: "ci",
    secret: Redacted.make("dh_example"),
    at,
  });
  yield* keys.add(key, "hash");
  return key;
});

const reread = (id: ApiKeyId) =>
  Effect.gen(function* () {
    const keys = yield* ApiKeyRepository;
    return Option.getOrThrow(yield* keys.findById(id));
  });

describe("ApiKeyRepositoryD1", () => {
  it.effect("a use recorded after a revocation leaves the key revoked", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeyRepository;
      const key = yield* stored;

      // A request read the key before it was revoked, and records its use
      // after: what `ApiKeys.authenticate` does in another Worker.
      yield* keys.revoke(key.id, later(1));
      yield* keys.recordUse(key.id, later(2));
      const after = yield* reread(key.id);

      expect(after.revokedAt).toEqual(later(1));
      expect(after.lastUsedAt).toEqual(later(2));
      expect(after.isRevoked).toBe(true);
    }).pipe(Effect.provide(Repository)),
  );

  it.effect("revoking twice keeps the first time, and says so", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeyRepository;
      const key = yield* stored;

      const first = yield* keys.revoke(key.id, later(1));
      const second = yield* keys.revoke(key.id, later(5));

      expect(Option.getOrThrow(first).revokedAt).toEqual(later(1));
      expect(Option.getOrThrow(second).revokedAt).toEqual(later(1));
      expect((yield* reread(key.id)).revokedAt).toEqual(later(1));
    }).pipe(Effect.provide(Repository)),
  );

  it.effect("recording a use changes nothing else", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeyRepository;
      const key = yield* stored;

      yield* keys.recordUse(key.id, later(3));

      expect(yield* reread(key.id)).toEqual(
        new ApiKey({ ...key, lastUsedAt: later(3) }),
      );
    }).pipe(Effect.provide(Repository)),
  );

  it.effect("revoking a key nobody has finds nothing", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeyRepository;

      const revoked = yield* keys.revoke(
        ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
        at,
      );

      expect(revoked).toEqual(Option.none());
    }).pipe(Effect.provide(Repository)),
  );
});
