/**
 * Verifying a webhook from a source, run for real: the source's secrets
 * from SQLite through the real cipher, made keys under the source's
 * scheme, and the check. Signatures are made with `node:crypto`, as a
 * provider makes them, apart from the code under test.
 *
 * With no secret the verdict is `NoSecret`; the right one verifies, as
 * the current secret; a rolled one's previous secret still verifies,
 * named as the previous; a secret the scheme cannot use is passed over; a
 * secret that does not decrypt, or a key that cannot be read, is no
 * verdict at all. And `schemeOf` reads what
 * routing says of a source, or refuses it naming the source.
 */
import { describe, expect } from "bun:test";
import { createHmac } from "node:crypto";
import {
  Cipher,
  SecretsKeyUnavailable,
} from "@durablehooks/signatures/application/Cipher";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import {
  schemeOf,
  Verification,
} from "@durablehooks/signatures/application/Verification";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { secrets as secretsTable } from "../src/schema.ts";
import * as SecretRepositorySqlite from "../src/SecretRepositorySqlite.ts";
import { environmentId, SecretsTestLayer } from "./support.ts";

const VerificationTestLayer = Verification.layer.pipe(
  Layer.provideMerge(SecretsTestLayer),
);

const start = Date.UTC(2026, 10, 30, 12, 0, 0);
const arrived = DateTime.makeUnsafe(start);
const signedAt = Math.floor(start / 1000) - 10;

const first = "whsec_stripe_first_secret_1111";
const second = "whsec_stripe_second_secret_2222";

const body = '{"type":"payment_intent.succeeded"}';

/** A scheme from what routing says, as the object reads it. */
const scheme = (verify: unknown): Scheme => {
  const read = Result.getOrThrow(schemeOf("stripe", verify));
  if (read === undefined) {
    throw new Error("the source does not verify");
  }
  return read;
};

const stripe = scheme("stripe");

/** Stripe's header, signed with `secret` at `signedAt`, as Stripe signs. */
const stripeSigned = (secret: string) => ({
  "stripe-signature": `t=${signedAt},v1=${createHmac("sha256", secret)
    .update(`${signedAt}.${body}`)
    .digest("hex")}`,
});

const setStripe = (secret: string, keepPreviousSeconds = 0) =>
  Effect.flatMap(Effect.service(Secrets), (secrets) =>
    secrets.setSource({
      environmentId,
      name: "stripe",
      secret: SigningSecret.make(secret),
      keepPreviousSeconds,
      setBy: "usr_owner",
    }),
  );

const check = (headers: Record<string, string>, under: Scheme = stripe) =>
  Effect.flatMap(Effect.service(Verification), (verification) =>
    verification.check({
      environmentId,
      source: "stripe",
      scheme: under,
      request: { headers, body: new TextEncoder().encode(body) },
      at: arrived,
    }),
  );

describe("Verification", () => {
  it.effect(
    "a source with no secret fails for NoSecret, with no step taken",
    () =>
      Effect.gen(function* () {
        const checked = yield* check(stripeSigned(first));

        expect(checked.verified).toBe(false);
        expect(checked.verdict).toMatchObject({
          _tag: "Failed",
          reason: { _tag: "NoSecret" },
        });
        expect(checked.steps).toEqual([]);
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect("the right secret verifies, as the current one", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* setStripe(first);

      const checked = yield* check(stripeSigned(first));

      expect(checked.verified).toBe(true);
      expect(checked.verdict).toMatchObject({
        _tag: "Verified",
        key: { lastFour: "1111", standing: "current" },
      });
      expect(checked.steps.map((step) => step._tag)).toEqual([
        "HeaderFound",
        "HeaderRead",
        "HeaderRead",
        "TimestampWithin",
        "SignatureMatched",
      ]);
    }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect(
    "a secret rolled with an overlap: the previous one still verifies, named as previous",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(first);
        yield* setStripe(second, 86_400);

        const byOld = yield* check(stripeSigned(first));
        const byNew = yield* check(stripeSigned(second));

        expect(byOld.verdict).toMatchObject({
          _tag: "Verified",
          key: { lastFour: "1111", standing: "previous" },
        });
        expect(byNew.verdict).toMatchObject({
          _tag: "Verified",
          key: { lastFour: "2222", standing: "current" },
        });
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect(
    "rolled to another secret ending alike: each verdict names its key by when its secret was set",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(first);
        yield* TestClock.adjust("1 hour");
        const alike = "whsec_stripe_another_secret_1111";
        yield* setStripe(alike, 86_400);

        const byOld = yield* check(stripeSigned(first));
        const byNew = yield* check(stripeSigned(alike));

        // The same four characters, told apart by a time nothing secret is
        // read from.
        expect(byOld.verdict).toMatchObject({
          _tag: "Verified",
          key: {
            lastFour: "1111",
            standing: "previous",
            setAt: DateTime.makeUnsafe(start),
          },
        });
        expect(byNew.verdict).toMatchObject({
          _tag: "Verified",
          key: {
            lastFour: "1111",
            standing: "current",
            setAt: DateTime.makeUnsafe(start + 3_600_000),
          },
        });
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect(
    "a wrong signature fails for NoMatch, naming each secret tried",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(first);
        yield* setStripe(second, 86_400);

        const checked = yield* check(stripeSigned("whsec_someone_else_9999"));

        expect(checked.verdict).toMatchObject({
          _tag: "Failed",
          reason: {
            _tag: "NoMatch",
            tried: [
              { lastFour: "2222", standing: "current" },
              { lastFour: "1111", standing: "previous" },
            ],
          },
        });
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect(
    "a secret the scheme cannot make a key of is passed over: with none left, NoSecret",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        // Set while the source verified as Stripe, which takes any text;
        // Standard Webhooks wants base64 after `whsec_`.
        yield* setStripe("not-base64-at-all");

        const checked = yield* check(
          { "webhook-id": "msg_1" },
          scheme("standard-webhooks"),
        );

        expect(checked.verdict).toMatchObject({
          _tag: "Failed",
          reason: { _tag: "NoSecret" },
        });
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect(
    "a secret that does not decrypt is no verdict: the check fails, and says nothing of a secret",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setStripe(first);
        const db = yield* Database;
        // Moved here from another name, so it does not decrypt here.
        yield* db
          .update(secretsTable)
          .set({ nonce: new Uint8Array(12) })
          .where(eq(secretsTable.name, "stripe"));

        const error = yield* check(stripeSigned(first)).pipe(Effect.flip);

        expect(error._tag).toBe("SecretUnreadable");
        expect(JSON.stringify(error)).not.toContain(first);
      }).pipe(Effect.provide(VerificationTestLayer)),
  );

  it.effect("a key that cannot be read is no verdict either", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* setStripe(first);
      // An instance whose cipher cannot read the key: one that has read
      // it keeps it, so this is a cold instance during a fault.
      const fresh = yield* Effect.service(Verification).pipe(
        Effect.provide(
          Layer.fresh(Verification.layer).pipe(
            Layer.provide(
              Layer.fresh(Secrets.layer).pipe(
                Layer.provide(SecretRepositorySqlite.layer),
                Layer.provide(
                  Layer.succeed(
                    Cipher,
                    Cipher.of({
                      encrypt: () =>
                        Effect.fail(
                          new SecretsKeyUnavailable({ message: "unreadable" }),
                        ),
                      decrypt: () =>
                        Effect.fail(
                          new SecretsKeyUnavailable({ message: "unreadable" }),
                        ),
                      sealingVersion: 1,
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      const error = yield* fresh
        .check({
          environmentId,
          source: "stripe",
          scheme: stripe,
          request: {
            headers: stripeSigned(first),
            body: new TextEncoder().encode(body),
          },
          at: arrived,
        })
        .pipe(Effect.flip);

      expect(error._tag).toBe("SecretsKeyUnavailable");
    }).pipe(Effect.provide(VerificationTestLayer)),
  );
});

describe("schemeOf", () => {
  it.effect("a source routing says nothing of does not verify", () =>
    Effect.sync(() => {
      expect(Result.getOrThrow(schemeOf("stripe", undefined))).toBeUndefined();
    }),
  );

  it.effect("reads a preset's name, and a preset with its mode", () =>
    Effect.sync(() => {
      expect(stripe.name).toBe("stripe");
      expect(stripe.mode).toBe("enforce");
      const github = scheme({ as: "github", mode: "report" });
      expect(github.name).toBe("github");
      expect(github.mode).toBe("report");
    }),
  );

  it.effect(
    "refuses what the registry does not accept, naming the source",
    () =>
      Effect.sync(() => {
        const refused = schemeOf("stripe", "strip");

        expect(Result.isFailure(refused)).toBe(true);
        if (Result.isFailure(refused)) {
          expect(refused.failure._tag).toBe("InvalidVerify");
          expect(refused.failure.source).toBe("stripe");
          expect(refused.failure.message).toContain('"stripe" | "github"');
        }
      }),
  );
});
