/**
 * What `dh verify` decides and prints without checking anything itself:
 * the preset `--as` names, when `--at` says the webhook arrived, and a
 * check as a person reads it, each step and then the verdict, with the
 * preset's hint on a failure. The checks printed are real ones, made by
 * the registry's schemes on crypto that answers at once.
 */
import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  HeaderFound,
  HeaderRead,
  SignatureMatched,
  TimestampWithin,
} from "@durablehooks/signatures/domain/Check";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Result } from "effect";
import * as Verify from "../src/Verify.ts";

const failure = <A>(result: Result.Result<A, Verify.VerifyUsage>) =>
  Result.isFailure(result) ? result.failure.message : undefined;

const now = DateTime.makeUnsafe("2025-01-01T00:00:30Z");

describe("Verify.presetName", () => {
  test("takes each preset the registry has", () => {
    for (const name of Presets.presetNames) {
      expect(Verify.presetName(name)).toEqual(Result.succeed(name));
    }
  });

  test("refuses another, listing the registry's", () => {
    expect(failure(Verify.presetName("strpe"))).toBe(
      "--as wants one of stripe, github, shopify, standard-webhooks, svix, gitlab. Got: strpe",
    );
  });
});

describe("Verify.arrivedAt", () => {
  test("is now without --at", () => {
    expect(Verify.arrivedAt(Option.none(), now)).toEqual(Result.succeed(now));
  });

  test("reads an ISO time", () => {
    const read = Verify.arrivedAt(
      Option.some("2024-06-01T10:00:00+02:00"),
      now,
    );
    expect(Result.map(read, DateTime.formatIso)).toEqual(
      Result.succeed("2024-06-01T08:00:00.000Z"),
    );
  });

  test("refuses what is not a time", () => {
    expect(failure(Verify.arrivedAt(Option.some("yesterday"), now))).toContain(
      "--at wants a time",
    );
  });
});

describe("Verify.stepLine", () => {
  const current = new KeyLabel({ lastFour: "9f2c", standing: "current" });
  const previous = new KeyLabel({ lastFour: "1a2b", standing: "previous" });

  test("says each step, passed or not", () => {
    const lines = [
      new HeaderFound({ header: "stripe-signature", passed: true }),
      new HeaderFound({ header: "stripe-signature", passed: false }),
      new HeaderRead({
        header: "stripe-signature",
        reading: "signature",
        passed: true,
        count: 2,
      }),
      new HeaderRead({
        header: "stripe-signature",
        reading: "timestamp",
        passed: false,
      }),
      new TimestampWithin({
        header: "stripe-signature",
        passed: false,
        signedAt: "2025-01-01T00:00:00.000Z",
        arrivedAt: "2025-01-01T00:10:00.000Z",
        differenceSeconds: 600,
        toleranceSeconds: 300,
      }),
      new SignatureMatched({
        compared: "signature",
        passed: true,
        matched: previous,
        tried: [current, previous],
      }),
      new SignatureMatched({
        compared: "token",
        passed: false,
        matched: null,
        tried: [current, previous],
      }),
    ].map(Verify.stepLine);
    expect(lines).toEqual([
      "ok  Found stripe-signature.",
      "x   No stripe-signature header.",
      "ok  Read 2 signatures in stripe-signature.",
      "x   Could not read the timestamp in stripe-signature.",
      "x   Signed 2025-01-01T00:00:00.000Z, 10 minutes before it arrived at 2025-01-01T00:10:00.000Z; 5 minutes allowed.",
      "ok  The signature matched the secret ending 1a2b.",
      "x   No token matched the secret ending 9f2c or the secret ending 1a2b.",
    ]);
  });
});

describe("Verify.report", () => {
  const secret = "whsec_stripe_endpoint_secret_9f2c";
  const body = '{"id":"evt_1"}';
  const t = 1_735_689_600;
  const signature = (key: string) =>
    `t=${t},v1=${createHmac("sha256", key).update(`${t}.${body}`).digest("hex")}`;

  const checked = (header: string) => {
    const scheme = Presets.resolve("stripe");
    const key = Result.getOrThrow(
      scheme.key(SigningSecret.make(secret), "current"),
    );
    return scheme
      .verify(
        {
          headers: { "stripe-signature": header },
          body: new TextEncoder().encode(body),
        },
        [key],
        now,
      )
      .pipe(
        Effect.map((check) => Verify.report(check, scheme)),
        Effect.provide(CryptoAtOnce),
      );
  };

  it.effect("prints every step, then the verdict", () =>
    Effect.gen(function* () {
      expect(yield* checked(signature(secret))).toBe(
        [
          "ok  Found stripe-signature.",
          "ok  Read 1 signature in stripe-signature.",
          "ok  Read the timestamp in stripe-signature.",
          "ok  Signed 2025-01-01T00:00:00.000Z, 30 seconds before it arrived at 2025-01-01T00:00:30.000Z; 5 minutes allowed.",
          "ok  The signature matched the secret ending 9f2c.",
          "",
          "Verified as stripe, with the secret ending 9f2c.",
        ].join("\n"),
      );
    }),
  );

  it.effect("says why it failed, with Stripe's hint, and no signature", () =>
    Effect.gen(function* () {
      const expected = signature(secret);
      const printed = yield* checked(signature("whsec_another_secret"));
      expect(printed.split("\n").slice(-3)).toEqual([
        "x   No signature matched the secret ending 9f2c.",
        "",
        "Not verified as stripe. No signature matched the secret ending 9f2c. Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
      ]);
      expect(printed).not.toContain(expected.slice(-64));
      expect(printed).not.toContain(secret);
    }),
  );
});
