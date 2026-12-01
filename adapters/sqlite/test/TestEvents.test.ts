/**
 * Signing a test event (`TestEvents`), run for real: the source's secrets
 * from SQLite through the real cipher, signed by the scheme's own `sign`,
 * then checked by the real check, as the object receives it. Without a
 * fault it verifies, under every preset that signs; each fault fails it
 * for the reason it should. A source that does not verify, or has no
 * secret, is sent as it is, and a fault on one that does not verify is
 * refused. Stripe's is also checked with `node:crypto`, as Stripe's own
 * library would check it.
 */
import { describe, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { TestEventRefused } from "@durablehooks/signatures/application/TestEventRefused";
import { TestEvents } from "@durablehooks/signatures/application/TestEvents";
import {
  schemeOf,
  Verification,
} from "@durablehooks/signatures/application/Verification";
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { environmentId, SignedTestLayer } from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const body = '{"id":"evt_test","type":"invoice.paid"}';
const bytes = new TextEncoder().encode(body);
const headers = {
  "content-type": "application/json",
  "user-agent": "Stripe/1.0",
};

const scheme = (verify: unknown): Scheme => {
  const read = Result.getOrThrow(schemeOf("stripe", verify));
  if (read === undefined) {
    throw new Error("the source does not verify");
  }
  return read;
};

const secrets: Record<string, string> = {
  stripe: "whsec_stripe_endpoint_secret_1234",
  github: "It's a Secret to Everybody",
  shopify: "shopify_app_secret_5678",
  "standard-webhooks": "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  svix: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  gitlab: "gitlab-token-abcd",
};

const setSecret = (secret: string) =>
  Effect.flatMap(Effect.service(Secrets), (all) =>
    all.setSource({
      environmentId,
      name: "stripe",
      secret: SigningSecret.make(secret),
      keepPreviousSeconds: 0,
      setBy: "usr_owner",
    }),
  );

/** A test event signed under `under`, then checked as it is received. */
const signAndCheck = (under: Scheme | undefined, fault: Fault | null) =>
  Effect.gen(function* () {
    const at = yield* DateTime.now;
    const signed = yield* (yield* TestEvents).sign({
      environmentId,
      source: "stripe",
      scheme: under,
      request: { headers, body: bytes },
      at,
      fault,
    });
    const checked =
      under === undefined
        ? undefined
        : yield* (yield* Verification).check({
            environmentId,
            source: "stripe",
            scheme: under,
            request: signed,
            at,
          });
    return { signed, checked };
  });

describe("A test event", () => {
  for (const preset of Object.keys(secrets)) {
    it.effect(`signed as ${preset}, with no fault, verifies`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSecret(secrets[preset]!);
        const { signed, checked } = yield* signAndCheck(scheme(preset), null);
        expect(checked?.verified).toBe(true);
        // What the client sent is kept, beside the signature.
        expect(signed.headers["user-agent"]).toBe("Stripe/1.0");
        expect(new TextDecoder().decode(signed.body)).toBe(body);
      }).pipe(Effect.provide(SignedTestLayer)),
    );
  }

  it.effect("signed as Stripe is what Stripe's own library accepts", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* setSecret(secrets["stripe"]!);
      const { signed } = yield* signAndCheck(scheme("stripe"), null);
      const seconds = start / 1000;
      expect(signed.headers["stripe-signature"]).toBe(
        `t=${seconds},v1=${createHmac("sha256", secrets["stripe"]!)
          .update(`${seconds}.${body}`)
          .digest("hex")}`,
      );
    }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "under Standard Webhooks with no id of its own is given one, and keeps one it has",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSecret(secrets["standard-webhooks"]!);
        const { signed } = yield* signAndCheck(
          scheme("standard-webhooks"),
          null,
        );
        expect(signed.headers["webhook-id"]).toMatch(/^msg_[0-9a-f]{24}$/);

        const kept = yield* (yield* TestEvents).sign({
          environmentId,
          source: "stripe",
          scheme: scheme("standard-webhooks"),
          request: { headers: { "webhook-id": "msg_mine" }, body: bytes },
          at: yield* DateTime.now,
          fault: null,
        });
        expect(kept.headers["webhook-id"]).toBe("msg_mine");
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  const faults: ReadonlyArray<readonly [Fault, string, object]> = [
    ["tampered", "NoMatch", { compared: "signature" }],
    [
      "stale",
      "TimestampOutside",
      { differenceSeconds: 600, toleranceSeconds: 300 },
    ],
    ["unsigned", "MissingHeader", { header: "stripe-signature" }],
    ["wrong-secret", "NoMatch", { compared: "signature" }],
  ];
  for (const [fault, reason, fields] of faults) {
    it.effect(`made ${fault} fails for ${reason}`, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSecret(secrets["stripe"]!);
        const { checked } = yield* signAndCheck(scheme("stripe"), fault);
        expect(checked?.verified).toBe(false);
        expect(checked?.verdict).toMatchObject({
          _tag: "Failed",
          reason: { _tag: reason, ...fields },
        });
      }).pipe(Effect.provide(SignedTestLayer)),
    );
  }

  it.effect(
    "made stale under a scheme that signs no time is refused; tampered under a token passes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSecret(secrets["github"]!);
        const refused = yield* signAndCheck(scheme("github"), "stale").pipe(
          Effect.flip,
        );
        expect(refused).toBeInstanceOf(TestEventRefused);
        expect(refused.message).toContain("github signs no time");

        yield* setSecret(secrets["gitlab"]!);
        const { checked } = yield* signAndCheck(scheme("gitlab"), "tampered");
        expect(checked?.verified).toBe(true);
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "made wrong-secret under basic authentication is signed with other credentials",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* setSecret("user:password");
        const { checked } = yield* signAndCheck(
          scheme({ as: "basic" }),
          "wrong-secret",
        );
        expect(checked?.verdict).toMatchObject({
          _tag: "Failed",
          reason: { _tag: "NoMatch", compared: "credentials" },
        });
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "from a source that does not verify is sent as it is, and a fault on it is refused",
    () =>
      Effect.gen(function* () {
        const { signed } = yield* signAndCheck(undefined, null);
        expect(signed.headers).toEqual(headers);
        const refused = yield* signAndCheck(undefined, "tampered").pipe(
          Effect.flip,
        );
        expect(refused).toBeInstanceOf(TestEventRefused);
        expect(refused.message).toContain("stripe does not verify");
      }).pipe(Effect.provide(SignedTestLayer)),
  );

  it.effect(
    "from a source with no secret is sent unsigned, whatever the fault, and fails NoSecret",
    () =>
      Effect.gen(function* () {
        for (const fault of [null, "tampered", "wrong-secret"] as const) {
          const { signed, checked } = yield* signAndCheck(
            scheme("stripe"),
            fault,
          );
          expect(signed.headers).toEqual(headers);
          expect(checked?.verdict).toMatchObject({
            _tag: "Failed",
            reason: { _tag: "NoSecret" },
          });
        }
      }).pipe(Effect.provide(SignedTestLayer)),
  );
});
