/**
 * The HMAC pattern, through the presets that use it and through settings
 * written out: each provider's scheme against signatures computed apart
 * with `node:crypto` (or published by the provider), every reason a check
 * fails, the timestamp's tolerance both ways, several signatures and
 * previous keys, and `sign` round-tripping with `verify`.
 */
import { createHmac } from "node:crypto";
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Result } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import * as SigningSecret from "../src/domain/SigningSecret.ts";
import {
  atSeconds,
  check,
  keyOf,
  keysOf,
  nodeHmac,
  outcome,
  schemeOf,
  sign,
  stepsOf,
  whsecBytes,
} from "./support.ts";

const stripe = schemeOf("stripe");
const github = schemeOf("github");
const shopify = schemeOf("shopify");
const standard = schemeOf("standard-webhooks");
const svix = schemeOf("svix");

const stripeSecret = "whsec_stripe_endpoint_secret_0001";
const previousStripeSecret = "whsec_stripe_endpoint_secret_0000";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';
const t = 1_750_000_000;

/** A Stripe-Signature as Stripe makes it. */
const stripeHeader = (secret: string, seconds: number, payload = body) =>
  `t=${seconds},v1=${nodeHmac("sha256", secret, `${seconds}.${payload}`, "hex")}`;

const stripeRequest = (header: string, payload = body) => ({
  headers: { "stripe-signature": header },
  body: payload,
});

describe("Stripe", () => {
  it.effect("verifies a signature Stripe would make", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        stripeRequest(stripeHeader(stripeSecret, t)),
        keysOf(stripe, stripeSecret),
        atSeconds(t + 3),
      );
      expect(outcome(checked)).toBe("Verified");
      expect(stepsOf(checked)).toEqual([
        "HeaderFound:ok",
        "HeaderRead:ok",
        "HeaderRead:ok",
        "TimestampWithin:ok",
        "SignatureMatched:ok",
      ]);
      expect(checked.verified).toBe(true);
    }),
  );

  it.effect("fails a tampered body as no match", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        stripeRequest(stripeHeader(stripeSecret, t), body.replace("1", "2")),
        keysOf(stripe, stripeSecret),
        atSeconds(t),
      );
      expect(outcome(checked)).toBe("NoMatch");
    }),
  );

  it.effect("fails a wrong secret, naming each secret tried", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        stripeRequest(stripeHeader("whsec_someone_else_entirely", t)),
        keysOf(stripe, stripeSecret, previousStripeSecret),
        atSeconds(t),
      );
      expect(checked.verdict).toMatchObject({
        _tag: "Failed",
        reason: {
          _tag: "NoMatch",
          compared: "signature",
          tried: [
            { lastFour: "0001", standing: "current" },
            { lastFour: "0000", standing: "previous" },
          ],
        },
      });
    }),
  );

  it.effect("accepts the previous secret, and says it was the previous", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        stripeRequest(stripeHeader(previousStripeSecret, t)),
        keysOf(stripe, stripeSecret, previousStripeSecret),
        atSeconds(t),
      );
      expect(checked.verdict).toMatchObject({
        _tag: "Verified",
        key: { lastFour: "0000", standing: "previous" },
      });
    }),
  );

  it.effect("reads several v1 signatures, and passes over v0 and others", () =>
    Effect.gen(function* () {
      const good = nodeHmac("sha256", stripeSecret, `${t}.${body}`, "hex");
      const other = nodeHmac("sha256", "whsec_other", `${t}.${body}`, "hex");
      const checked = yield* check(
        stripe,
        stripeRequest(`t=${t},v1=${other},v0=${good},v1=${good},x=1`),
        keysOf(stripe, stripeSecret),
        atSeconds(t),
      );
      expect(outcome(checked)).toBe("Verified");
      expect(checked.steps[1]).toMatchObject({
        _tag: "HeaderRead",
        reading: "signature",
        count: 2,
      });
    }),
  );

  it.effect("does not take a v0 signature as a v1", () =>
    Effect.gen(function* () {
      const good = nodeHmac("sha256", stripeSecret, `${t}.${body}`, "hex");
      const checked = yield* check(
        stripe,
        stripeRequest(`t=${t},v0=${good}`),
        keysOf(stripe, stripeSecret),
        atSeconds(t),
      );
      expect(checked.verdict).toMatchObject({
        reason: { _tag: "MalformedHeader", problem: "it has no v1 field" },
      });
    }),
  );

  it.effect("fails a missing header", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        { headers: { "content-type": "application/json" }, body },
        keysOf(stripe, stripeSecret),
        atSeconds(t),
      );
      expect(checked.verdict).toMatchObject({
        reason: { _tag: "MissingHeader", header: "stripe-signature" },
      });
      expect(stepsOf(checked)).toEqual(["HeaderFound:x"]);
    }),
  );

  for (const [header, problem] of [
    ["v1=abcd", "it has no t field"],
    [`t=${t}`, "it has no v1 field"],
    [`t=${t},t=${t},v1=abcd`, "it has more than one t field"],
    [`t=soon,v1=abcd`, "the timestamp is not a whole number of seconds"],
    [`t=${t},v1=not-hex`, "a signature is not hexadecimal"],
    ["", "it has no v1 field"],
    [
      `t=${t},${Array.from({ length: 9 }, () => "v1=abcd").join(",")}`,
      "it has more than 8 signatures",
    ],
  ] as const) {
    it.effect(`fails a malformed header: ${problem} (${header})`, () =>
      Effect.gen(function* () {
        const checked = yield* check(
          stripe,
          stripeRequest(header),
          keysOf(stripe, stripeSecret),
          atSeconds(t),
        );
        expect(checked.verdict).toMatchObject({
          reason: {
            _tag: "MalformedHeader",
            header: "stripe-signature",
            problem,
          },
        });
        expect(checked.steps.at(-1)).toMatchObject({
          _tag: "HeaderRead",
          passed: false,
        });
      }),
    );
  }

  it.effect(
    "fails a stale timestamp, with the two times and the difference",
    () =>
      Effect.gen(function* () {
        const checked = yield* check(
          stripe,
          stripeRequest(stripeHeader(stripeSecret, t)),
          keysOf(stripe, stripeSecret),
          atSeconds(t + 600),
        );
        expect(checked.verdict).toMatchObject({
          reason: {
            _tag: "TimestampOutside",
            differenceSeconds: 600,
            toleranceSeconds: 300,
          },
        });
        expect(checked.steps.at(-1)).toMatchObject({
          _tag: "TimestampWithin",
          passed: false,
          signedAt: "2025-06-15T15:06:40.000Z",
          arrivedAt: "2025-06-15T15:16:40.000Z",
          differenceSeconds: 600,
        });
      }),
  );

  it.effect("accepts a timestamp just inside the tolerance, either way", () =>
    Effect.gen(function* () {
      for (const arrived of [t + 300, t - 300]) {
        const checked = yield* check(
          stripe,
          stripeRequest(stripeHeader(stripeSecret, t)),
          keysOf(stripe, stripeSecret),
          atSeconds(arrived),
        );
        expect(outcome(checked)).toBe("Verified");
      }
    }),
  );

  it.effect("fails a timestamp in the future beyond the tolerance", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        stripe,
        stripeRequest(stripeHeader(stripeSecret, t + 301)),
        keysOf(stripe, stripeSecret),
        atSeconds(t),
      );
      expect(checked.verdict).toMatchObject({
        reason: { _tag: "TimestampOutside", differenceSeconds: -301 },
      });
    }),
  );

  it.effect("takes a tolerance given with the preset", () =>
    Effect.gen(function* () {
      const patient = schemeOf({ as: "stripe", toleranceSeconds: 900 });
      const checked = yield* check(
        patient,
        stripeRequest(stripeHeader(stripeSecret, t)),
        keysOf(patient, stripeSecret),
        atSeconds(t + 600),
      );
      expect(outcome(checked)).toBe("Verified");
      const strict = schemeOf({ as: "stripe", toleranceSeconds: 60 });
      const late = yield* check(
        strict,
        stripeRequest(stripeHeader(stripeSecret, t)),
        keysOf(strict, stripeSecret),
        atSeconds(t + 61),
      );
      expect(late.verdict).toMatchObject({
        reason: { _tag: "TimestampOutside", toleranceSeconds: 60 },
      });
    }),
  );

  it.effect("makes a fresh header that Stripe's own check accepts", () =>
    Effect.gen(function* () {
      const later = t + 86_400;
      const headers = yield* sign(
        stripe,
        stripeRequest(stripeHeader(stripeSecret, t)),
        keysOf(stripe, stripeSecret),
        atSeconds(later),
      );
      expect(headers).toEqual({
        "stripe-signature": stripeHeader(stripeSecret, later),
      });
    }),
  );

  it.effect("signs with every key, so a rolled secret overlaps", () =>
    Effect.gen(function* () {
      const headers = yield* sign(
        stripe,
        stripeRequest(""),
        keysOf(stripe, stripeSecret, previousStripeSecret),
        atSeconds(t),
      );
      const value = headers["stripe-signature"] ?? "";
      expect(value).toBe(
        [
          `t=${t}`,
          `v1=${nodeHmac("sha256", stripeSecret, `${t}.${body}`, "hex")}`,
          `v1=${nodeHmac("sha256", previousStripeSecret, `${t}.${body}`, "hex")}`,
        ].join(","),
      );
      for (const secret of [stripeSecret, previousStripeSecret]) {
        const checked = yield* check(
          stripe,
          stripeRequest(value),
          keysOf(stripe, secret),
          atSeconds(t),
        );
        expect(outcome(checked)).toBe("Verified");
      }
    }),
  );
});

describe("GitHub", () => {
  const secret = "a github webhook secret";
  const header = (payload: string) =>
    `sha256=${nodeHmac("sha256", secret, payload, "hex")}`;

  it.effect("verifies what GitHub would send", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        github,
        { headers: { "x-hub-signature-256": header(body) }, body },
        keysOf(github, secret),
        atSeconds(0),
      );
      expect(outcome(checked)).toBe("Verified");
      expect(stepsOf(checked)).toEqual([
        "HeaderFound:ok",
        "HeaderRead:ok",
        "SignatureMatched:ok",
      ]);
    }),
  );

  it.effect("needs the prefix", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        github,
        {
          headers: {
            "x-hub-signature-256": nodeHmac("sha256", secret, body, "hex"),
          },
          body,
        },
        keysOf(github, secret),
        atSeconds(0),
      );
      expect(checked.verdict).toMatchObject({
        reason: {
          _tag: "MalformedHeader",
          problem: "it does not start with sha256=",
        },
      });
    }),
  );

  it.effect("fails a tampered body, and ignores the clock", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        github,
        { headers: { "x-hub-signature-256": header(body) }, body: `${body} ` },
        keysOf(github, secret),
        atSeconds(4_000_000_000),
      );
      expect(outcome(checked)).toBe("NoMatch");
    }),
  );

  it.effect("signs as GitHub does", () =>
    Effect.gen(function* () {
      const headers = yield* sign(
        github,
        { headers: {}, body },
        keysOf(github, secret, "an older secret"),
        atSeconds(t),
      );
      // One signature only: GitHub's header carries one.
      expect(headers).toEqual({ "x-hub-signature-256": header(body) });
      expect(github.goesStale).toBe(false);
    }),
  );
});

describe("Shopify", () => {
  const secret = "shpss_0123456789abcdef";
  const header = (payload: string) =>
    nodeHmac("sha256", secret, payload, "base64");

  it.effect("verifies what Shopify would send", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        shopify,
        { headers: { "x-shopify-hmac-sha256": header(body) }, body },
        keysOf(shopify, secret),
        atSeconds(0),
      );
      expect(outcome(checked)).toBe("Verified");
    }),
  );

  it.effect("refuses a signature that is not base64 as malformed", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        shopify,
        { headers: { "x-shopify-hmac-sha256": "not base64!" }, body },
        keysOf(shopify, secret),
        atSeconds(0),
      );
      expect(checked.verdict).toMatchObject({
        reason: {
          _tag: "MalformedHeader",
          problem: "a signature is not base64",
        },
      });
    }),
  );

  it.effect("round-trips sign and verify", () =>
    Effect.gen(function* () {
      const keys = keysOf(shopify, secret);
      const headers = yield* sign(
        shopify,
        { headers: {}, body },
        keys,
        atSeconds(0),
      );
      expect(headers).toEqual({ "x-shopify-hmac-sha256": header(body) });
      const checked = yield* check(
        shopify,
        { headers, body },
        keys,
        atSeconds(0),
      );
      expect(outcome(checked)).toBe("Verified");
    }),
  );
});

describe("Standard Webhooks and Svix", () => {
  const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
  const previous = `whsec_${Buffer.from("an older key of sixteen").toString("base64")}`;
  const id = "msg_2abc";
  const sig = (key: string, seconds: number, payload = body) =>
    `v1,${nodeHmac("sha256", whsecBytes(key), `${id}.${seconds}.${payload}`, "base64")}`;

  for (const [scheme, prefix] of [
    [standard, "webhook"],
    [svix, "svix"],
  ] as const) {
    const request = (signature: string, seconds = t) => ({
      headers: {
        [`${prefix}-id`]: id,
        [`${prefix}-timestamp`]: String(seconds),
        [`${prefix}-signature`]: signature,
      },
      body,
    });

    it.effect(`${scheme.name}: verifies, reading every header`, () =>
      Effect.gen(function* () {
        const checked = yield* check(
          scheme,
          request(sig(secret, t)),
          keysOf(scheme, secret),
          atSeconds(t),
        );
        expect(outcome(checked)).toBe("Verified");
        expect(stepsOf(checked)).toEqual([
          "HeaderFound:ok",
          "HeaderFound:ok",
          "HeaderFound:ok",
          "HeaderRead:ok",
          "HeaderRead:ok",
          "HeaderRead:ok",
          "TimestampWithin:ok",
          "SignatureMatched:ok",
        ]);
      }),
    );

    it.effect(
      `${scheme.name}: several signatures, other versions passed over`,
      () =>
        Effect.gen(function* () {
          const checked = yield* check(
            scheme,
            request(`v2,abcd ${sig("whsec_b3RoZXI=", t)} ${sig(secret, t)}`),
            keysOf(scheme, secret),
            atSeconds(t),
          );
          expect(outcome(checked)).toBe("Verified");
          expect(checked.steps[3]).toMatchObject({ count: 2 });
        }),
    );

    it.effect(`${scheme.name}: a previous secret matches`, () =>
      Effect.gen(function* () {
        const checked = yield* check(
          scheme,
          request(sig(previous, t)),
          keysOf(scheme, secret, previous),
          atSeconds(t),
        );
        expect(checked.verdict).toMatchObject({
          key: { standing: "previous" },
        });
      }),
    );

    it.effect(`${scheme.name}: every header is needed`, () =>
      Effect.gen(function* () {
        for (const missing of ["id", "timestamp", "signature"]) {
          const { [`${prefix}-${missing}`]: _, ...headers } = request(
            sig(secret, t),
          ).headers;
          const checked = yield* check(
            scheme,
            { headers, body },
            keysOf(scheme, secret),
            atSeconds(t),
          );
          expect(checked.verdict).toMatchObject({
            reason: { _tag: "MissingHeader", header: `${prefix}-${missing}` },
          });
        }
      }),
    );

    it.effect(`${scheme.name}: malformed headers`, () =>
      Effect.gen(function* () {
        const cases = [
          [
            request("v2,abcd"),
            `${prefix}-signature`,
            "it has no signature starting v1,",
          ],
          [
            request("v1,@@@@"),
            `${prefix}-signature`,
            "a signature is not base64",
          ],
          [
            request(sig(secret, t), Number.NaN),
            `${prefix}-timestamp`,
            "the timestamp is not a whole number of seconds",
          ],
        ] as const;
        for (const [given, header, problem] of cases) {
          const checked = yield* check(
            scheme,
            given,
            keysOf(scheme, secret),
            atSeconds(t),
          );
          expect(checked.verdict).toMatchObject({
            reason: { _tag: "MalformedHeader", header, problem },
          });
        }
      }),
    );

    it.effect(`${scheme.name}: a stale and a future timestamp`, () =>
      Effect.gen(function* () {
        const stale = yield* check(
          scheme,
          request(sig(secret, t)),
          keysOf(scheme, secret),
          atSeconds(t + 301),
        );
        expect(outcome(stale)).toBe("TimestampOutside");
        const future = yield* check(
          scheme,
          request(sig(secret, t + 301), t + 301),
          keysOf(scheme, secret),
          atSeconds(t),
        );
        expect(outcome(future)).toBe("TimestampOutside");
      }),
    );

    it.effect(`${scheme.name}: a changed id fails the match`, () =>
      Effect.gen(function* () {
        const given = request(sig(secret, t));
        const checked = yield* check(
          scheme,
          {
            ...given,
            headers: { ...given.headers, [`${prefix}-id`]: "msg_other" },
          },
          keysOf(scheme, secret),
          atSeconds(t),
        );
        expect(outcome(checked)).toBe("NoMatch");
      }),
    );

    it.effect(
      `${scheme.name}: signs fresh with every key, keeping the id`,
      () =>
        Effect.gen(function* () {
          const keys = keysOf(scheme, secret, previous);
          const later = t + 3600;
          const headers = yield* sign(
            scheme,
            request(sig(secret, t)),
            keys,
            atSeconds(later),
          );
          expect(headers).toEqual({
            [`${prefix}-id`]: id,
            [`${prefix}-timestamp`]: String(later),
            [`${prefix}-signature`]: `${sig(secret, later)} ${sig(previous, later)}`,
          });
          const checked = yield* check(
            scheme,
            { headers, body },
            keys,
            atSeconds(later),
          );
          expect(outcome(checked)).toBe("Verified");
          expect(scheme.goesStale).toBe(true);
        }),
    );

    it.effect(`${scheme.name}: cannot sign without the sender's id`, () =>
      Effect.gen(function* () {
        const failed = yield* sign(
          scheme,
          { headers: {}, body },
          keysOf(scheme, secret),
          atSeconds(t),
        ).pipe(Effect.flip);
        expect(failed._tag).toBe("CannotSign");
      }),
    );
  }

  it.effect(
    "an id with a space or a non-ASCII character is read as sent, verifies, and is signed again as read",
    () =>
      Effect.gen(function* () {
        for (const odd of ["msg 2abc", "msg_é"]) {
          const signature = `v1,${nodeHmac("sha256", whsecBytes(secret), `${odd}.${t}.${body}`, "base64")}`;
          const request = {
            headers: {
              "webhook-id": odd,
              "webhook-timestamp": String(t),
              "webhook-signature": signature,
            },
            body,
          };
          const keys = keysOf(standard, secret);
          const checked = yield* check(standard, request, keys, atSeconds(t));
          expect(outcome(checked)).toBe("Verified");
          const headers = yield* sign(standard, request, keys, atSeconds(t));
          expect(headers["webhook-id"]).toBe(odd);
          expect(headers["webhook-signature"]).toBe(signature);
        }
      }),
  );

  it.effect("refuses a secret that is not base64 after whsec_", () =>
    Effect.sync(() => {
      const key = standard.key(
        SigningSecret.make("whsec_not base64!"),
        "current",
      );
      expect(Result.isFailure(key)).toBe(true);
      // The secret is never in what is said of it.
      expect(JSON.stringify(key)).not.toContain("not base64!");
      // Without the prefix, the whole text is read as base64.
      expect(
        Result.isSuccess(
          standard.key(
            SigningSecret.make("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"),
            "current",
          ),
        ),
      ).toBe(true);
    }),
  );
});

describe("an HMAC written out", () => {
  it.effect("runs settings a config file gives, sha1 and sha512 too", () =>
    Effect.gen(function* () {
      for (const algorithm of ["sha1", "sha512"] as const) {
        const custom = schemeOf({
          as: "hmac",
          algorithm,
          encoding: "hex",
          signature: { header: "x-signature" },
          timestamp: { header: "x-timestamp", toleranceSeconds: 60 },
          signed: ["timestamp", { literal: ":" }, "body"],
          mode: "report",
        });
        expect(custom.mode).toBe("report");
        expect(custom.preset._tag).toBe("None");
        const secret = "custom secret";
        const checked = yield* check(
          custom,
          {
            headers: {
              "x-signature": nodeHmac(algorithm, secret, `${t}:${body}`, "hex"),
              "x-timestamp": String(t),
            },
            body,
          },
          [keyOf(custom, secret)],
          atSeconds(t + 59),
        );
        expect(outcome(checked)).toBe("Verified");
      }
    }),
  );
});

describe("the work an unauthenticated request can ask for", () => {
  it.effect(
    "eight signatures against three keys: one HMAC of the body per key",
    () =>
      Effect.gen(function* () {
        let hmacs = 0;
        const counting = Mac.layerWebCryptoWith({
          hmac: (hash, key, data) => {
            hmacs++;
            return new Uint8Array(
              createHmac(hash.replace("-", "").toLowerCase(), key)
                .update(data)
                .digest(),
            );
          },
        }).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));
        const forged = Array.from(
          { length: 8 },
          (_, index) => `v1=${String(index).repeat(64)}`,
        ).join(",");
        const checked = yield* stripe
          .verify(
            {
              headers: { "stripe-signature": `t=${t},${forged}` },
              body: new TextEncoder().encode(body),
            },
            keysOf(stripe, stripeSecret, previousStripeSecret, "a third"),
            atSeconds(t),
          )
          .pipe(Effect.provide(counting));
        expect(outcome(checked)).toBe("NoMatch");
        expect(hmacs).toBe(3);
      }),
  );
});
