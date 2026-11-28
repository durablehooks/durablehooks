/** The slug of an ingest address: its shape, and that it is never reused. */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import * as EnvironmentSlug from "../src/domain/EnvironmentSlug.ts";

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
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});
