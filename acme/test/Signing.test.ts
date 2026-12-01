/**
 * Signatures as the providers make them: the same bytes Node's crypto
 * gives for the provider's recipe, and a check that holds only for the
 * body and header that were signed.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { createHmac } from "node:crypto";
import { Effect } from "effect";
import * as OurSignature from "../src/domain/OurSignature.ts";
import * as Signing from "../src/domain/Signing.ts";
import * as Webhook from "../src/domain/Webhook.ts";
import { at, Crypto } from "./support.ts";

const secret = "whsec_acme";
const body = new TextEncoder().encode('{"id":"evt"}');

it.effect("signs as Stripe does: t=<seconds>,v1=HMAC(<seconds>.<body>)", () =>
  Effect.gen(function* () {
    const signed = yield* Signing.sign("stripe", secret, body, 1_700_000_000);
    const expected = createHmac("sha256", secret)
      .update("1700000000.")
      .update(body)
      .digest("hex");
    expect(signed).toEqual({
      name: "stripe-signature",
      value: `t=1700000000,v1=${expected}`,
    });
  }).pipe(Effect.provide(Crypto)),
);

it.effect("signs as GitHub does: sha256=HMAC(<body>)", () =>
  Effect.gen(function* () {
    const signed = yield* Signing.sign("github", secret, body, 0);
    const expected = createHmac("sha256", secret).update(body).digest("hex");
    expect(signed).toEqual({
      name: "x-hub-signature-256",
      value: `sha256=${expected}`,
    });
  }).pipe(Effect.provide(Crypto)),
);

it.effect("a signature verifies for its own body only", () =>
  Effect.gen(function* () {
    for (const provider of ["stripe", "github"] as const) {
      const signed = yield* Signing.sign(provider, secret, body, 1_700_000_000);
      const headers = { [signed.name]: signed.value };
      expect(yield* Signing.verify(provider, secret, headers, body)).toBe(true);
      const changed = new Uint8Array(body);
      changed[2] = 0x58;
      expect(yield* Signing.verify(provider, secret, headers, changed)).toBe(
        false,
      );
      expect(yield* Signing.verify(provider, "another", headers, body)).toBe(
        false,
      );
      expect(yield* Signing.verify(provider, secret, {}, body)).toBe(false);
      expect(
        yield* Signing.verify(
          provider,
          secret,
          { [signed.name]: "nonsense" },
          body,
        ),
      ).toBe(false);
    }
  }).pipe(Effect.provide(Crypto)),
);

it.effect(
  "a webhook carries its event in a header and in its body, signed",
  () =>
    Effect.gen(function* () {
      for (const kind of ["json", "large", "binary"] as const) {
        const webhook = yield* Webhook.build({
          kind,
          provider: "github",
          eventId: "20261130T1200Z-intact-00",
          scenario: "intact",
          sentAt: at("2026-11-30T12:00:00Z"),
          secret,
        });
        expect(webhook.headers["x-acme-event"]).toBe(
          "20261130T1200Z-intact-00",
        );
        expect(
          new TextDecoder("latin1")
            .decode(webhook.body)
            .includes("20261130T1200Z-intact-00"),
        ).toBe(true);
        expect(
          yield* Signing.verify(
            "github",
            secret,
            webhook.headers,
            webhook.body,
          ),
        ).toBe(true);
      }
    }).pipe(Effect.provide(Crypto)),
);

it.effect("the large body is about 512 KB, the binary one is not text", () =>
  Effect.sync(() => {
    const input = {
      provider: "stripe" as const,
      eventId: "e",
      scenario: "intact",
      seconds: 0,
    };
    const large = Webhook.bodyOf({ ...input, kind: "large" });
    expect(large.byteLength).toBeGreaterThan(500 * 1024);
    expect(large.byteLength).toBeLessThan(600 * 1024);
    const binary = Webhook.bodyOf({ ...input, kind: "binary" });
    expect(() =>
      new TextDecoder("utf-8", { fatal: true }).decode(binary),
    ).toThrow();
    expect(new Set(binary).size).toBe(256);
  }),
);

it.effect(
  "checks the service's signature as the Standard Webhooks specification's own example says",
  () =>
    Effect.gen(function* () {
      // The specification's example: its secret, id, time, body and signature.
      const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
      const headers = {
        "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
        "webhook-timestamp": "1614265330",
        "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
      };
      const example = new TextEncoder().encode('{"test": 2432232314}');
      expect(yield* OurSignature.verify(secret, headers, example)).toBe(
        "verifies",
      );
      // Any one of several, separated by spaces, will do.
      expect(
        yield* OurSignature.verify(
          secret,
          {
            ...headers,
            "webhook-signature": `v1,bm90IGl0 v2,abc ${headers["webhook-signature"]}`,
          },
          example,
        ),
      ).toBe("verifies");
      expect(
        yield* OurSignature.verify(
          secret,
          headers,
          new TextEncoder().encode('{"test": 2432232315}'),
        ),
      ).toBe("fails");
      expect(
        yield* OurSignature.verify(
          "whsec_bm90IHRoZSBzZWNyZXQ=",
          headers,
          example,
        ),
      ).toBe("fails");
      const { "webhook-id": _, ...withoutId } = headers;
      expect(yield* OurSignature.verify(secret, withoutId, example)).toBe(
        "missing",
      );
    }).pipe(Effect.provide(Crypto)),
);

it.effect(
  "checks a Stripe signature as Stripe's library does: any v1 of the header, over <t>.<body>",
  () =>
    Effect.gen(function* () {
      const t = 1_700_000_000;
      const good = createHmac("sha256", secret)
        .update(`${t}.`)
        .update(body)
        .digest("hex");
      expect(
        yield* Signing.stripeCheck(secret, `t=${t},v1=${good}`, body),
      ).toEqual({ timestamp: t, matches: true });
      // Rolled: two v1, the good one second, and a v0 passed over.
      expect(
        yield* Signing.stripeCheck(
          secret,
          `t=${t},v1=${"0".repeat(64)},v0=abc,v1=${good}`,
          body,
        ),
      ).toEqual({ timestamp: t, matches: true });
      expect(
        yield* Signing.stripeCheck(secret, `t=${t + 1},v1=${good}`, body),
      ).toEqual({ timestamp: t + 1, matches: false });
      expect(yield* Signing.stripeCheck(secret, undefined, body)).toEqual({
        timestamp: null,
        matches: false,
      });
    }).pipe(Effect.provide(Crypto)),
);

it.effect(
  "a source's secret is derived from Acme's signing secret and the source, so a deploy keeps it",
  () =>
    Effect.gen(function* () {
      const one = yield* Signing.sourceSecret("acme-secret", "verified");
      expect(one).toBe(
        `whsec_${createHmac("sha256", "acme-secret").update("acme-source-secret:verified").digest("hex")}`,
      );
      expect(yield* Signing.sourceSecret("acme-secret", "verified")).toBe(one);
      expect(yield* Signing.sourceSecret("acme-secret", "forged")).not.toBe(
        one,
      );
      expect(Signing.lastFour(one)).toBe(one.slice(-4));
      // A forged body is other bytes than the ones signed.
      expect(new TextDecoder().decode(Signing.forge(body))).toBe(
        '{"id":"evt","amount":1000000}',
      );
    }).pipe(Effect.provide(Crypto)),
);
