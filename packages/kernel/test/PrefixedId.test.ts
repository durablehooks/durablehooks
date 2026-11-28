/**
 * The identifiers every kind of record is named with: well-formed, sorted by
 * the time they were made, bounded by a moment, and never mistaken for
 * another kind's. Tested through `EnvironmentId`, one kind like any other.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import * as EnvironmentId from "../src/EnvironmentId.ts";
import * as PrefixedId from "../src/PrefixedId.ts";

describe("PrefixedId", () => {
  it.effect("generates an identifier its own Schema accepts", () =>
    Effect.gen(function* () {
      const id = yield* EnvironmentId.generate;

      expect(id).toMatch(/^env_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(Schema.is(EnvironmentId.EnvironmentId)(id)).toBe(true);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("sorts identifiers by the time they were made", () =>
    Effect.gen(function* () {
      const first = yield* EnvironmentId.generate;
      yield* TestClock.adjust("1 second");
      const second = yield* EnvironmentId.generate;
      const sameMillisecond = yield* EnvironmentId.generate;

      expect(first < second).toBe(true);
      expect(second < sameMillisecond).toBe(true);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("bounds the identifiers made from a moment on", () =>
    Effect.gen(function* () {
      const before = yield* EnvironmentId.generate;
      yield* TestClock.adjust("1 second");
      const moment = yield* DateTime.now;
      const atTheMoment = yield* EnvironmentId.generate;
      yield* TestClock.adjust("1 second");
      const after = yield* EnvironmentId.generate;

      const floor = PrefixedId.prefix("env").floor(EnvironmentId.EnvironmentId)(
        moment,
      );

      expect(Schema.is(EnvironmentId.EnvironmentId)(floor)).toBe(true);
      expect(before < floor).toBe(true);
      expect(floor <= atTheMoment).toBe(true);
      expect(floor < after).toBe(true);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect("rejects another kind's identifier", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(EnvironmentId.EnvironmentId);
      const exit = yield* Effect.exit(decode("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"));

      expect(exit._tag).toBe("Failure");
    }),
  );
});
