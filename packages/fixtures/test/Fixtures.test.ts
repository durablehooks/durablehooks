/**
 * The fixtures' registry, every fixture of it: it builds JSON, carries the
 * headers its provider sends, names a provider the presets' registry has,
 * is recognisably a test, holds nothing like a secret or a card number,
 * and two builds share no identifier.
 */
import { describe, expect, test } from "bun:test";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { DateTime, Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Built, Fixture } from "../src/Fixture.ts";
import * as Fixtures from "../src/Fixtures.ts";
import * as Fresh from "../src/Fresh.ts";

const build = (fixture: Fixture): Built =>
  Effect.runSync(
    Fixtures.build(fixture).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

/** The headers each provider sends with every event, besides a signature. */
const providersHeaders: Record<string, ReadonlyArray<string>> = {
  polar: ["content-type", "webhook-api-version"],
  stripe: ["user-agent", "content-type"],
  github: ["x-github-event", "x-github-delivery", "user-agent", "content-type"],
  shopify: [
    "x-shopify-topic",
    "x-shopify-shop-domain",
    "x-shopify-webhook-id",
    "content-type",
  ],
};

/** Every string in a JSON value that looks like an identifier. */
const identifiers = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") {
    return /^[a-z]+_[A-Za-z0-9_]{8,}$/.test(value) ||
      /^[0-9a-f]{40}$/.test(value)
      ? [value]
      : [];
  }
  // A large number is an identifier, but not a time in unix seconds,
  // which two builds in one second share.
  if (typeof value === "number") {
    return value >= 1e8 &&
      Number.isInteger(value) &&
      !(value > 1e9 && value < 3e9)
      ? [String(value)]
      : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap(identifiers);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(identifiers);
  }
  return [];
};

describe("The fixtures", () => {
  test("are the events the plan begins with", () => {
    expect(
      Fixtures.fixtures.map(
        (fixture) => `${fixture.provider} ${fixture.event}`,
      ),
    ).toEqual([
      "stripe payment_intent.succeeded",
      "stripe checkout.session.completed",
      "stripe invoice.paid",
      "stripe invoice.payment_failed",
      "stripe customer.subscription.created",
      "stripe customer.subscription.deleted",
      "stripe charge.refunded",
      "github ping",
      "github push",
      "github pull_request.opened",
      "github issues.opened",
      "shopify orders/create",
      "shopify orders/paid",
      "shopify app/uninstalled",
      "polar subscription.active",
      "polar subscription.created",
      "polar subscription.updated",
      "polar subscription.canceled",
      "polar subscription.uncanceled",
      "polar subscription.cycled",
      "polar subscription.revoked",
      "polar subscription.past_due",
    ]);
    expect(Fixtures.providers).toEqual([
      "stripe",
      "github",
      "shopify",
      "polar",
    ]);
  });

  test("are found by provider and event, and only so", () => {
    expect(Fixtures.forProvider("github")).toHaveLength(4);
    expect(Fixtures.forProvider("gitlab")).toEqual([]);
    expect(Fixtures.find("stripe", "invoice.paid")._tag).toBe("Some");
    expect(Fixtures.find("github", "invoice.paid")._tag).toBe("None");
  });

  for (const fixture of Fixtures.fixtures) {
    describe(`${fixture.provider} ${fixture.event}`, () => {
      const built = build(fixture);
      const body = JSON.parse(built.body) as Record<string, unknown>;

      test("names a provider the presets' registry has, and says what it is", () => {
        expect(Presets.presetNames).toContain(
          fixture.provider as Presets.PresetName,
        );
        expect(fixture.description.length).toBeGreaterThan(10);
        expect(fixture.description).not.toContain("\n");
      });

      test("builds JSON, in lower-case headers its provider sends", () => {
        expect(typeof body).toBe("object");
        for (const name of providersHeaders[fixture.provider] ?? []) {
          expect(built.headers[name]).toBeString();
        }
        for (const name of Object.keys(built.headers)) {
          expect(name).toBe(name.toLowerCase());
        }
      });

      test("carries no signature: the service makes it", () => {
        for (const name of Object.keys(built.headers)) {
          expect(name).not.toMatch(/signature|hmac|token/);
        }
      });

      test("is recognisably a test, and holds nothing like a card or a secret", () => {
        expect(built.body).not.toMatch(/whsec_|sk_live|\b\d{13,19}\b.*card/);
        expect(built.body).not.toMatch(/\b4242424242424242\b/);
        expect(built.body).not.toContain('"livemode":true');
        if (fixture.provider === "stripe") {
          expect(body["livemode"]).toBe(false);
          expect(body["type"]).toBe(fixture.event);
        }
        if (fixture.provider === "shopify") {
          expect(built.headers["x-shopify-topic"]).toBe(fixture.event);
        }
        if (fixture.provider === "github") {
          expect(
            fixture.event.startsWith(built.headers["x-github-event"]!),
          ).toBe(true);
          // The hook's target is the repository the body names.
          expect(built.headers["x-github-hook-installation-target-id"]).toBe(
            String((body["repository"] as { readonly id: number }).id),
          );
        }
        // Every address is an example one.
        for (const email of built.body.match(/[\w.+-]+@[\w.-]+/g) ?? []) {
          expect(email).toMatch(/@example\.com$/);
        }
      });

      test("two builds share no identifier", () => {
        const again = build(fixture);
        const first = new Set(identifiers(body));
        const second = identifiers(JSON.parse(again.body));
        expect(first.size).toBeGreaterThan(0);
        expect(second.filter((id) => first.has(id))).toEqual([]);
      });
    });
  }
});

describe("Fresh", () => {
  const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");

  test("writes the time as each provider does", () => {
    const fresh = Fresh.make(at, new Uint8Array([1, 2, 3]));
    expect(fresh.seconds).toBe(1_796_126_400);
    expect(fresh.iso).toBe("2026-12-01T12:00:00.000Z");
    expect(fresh.secondsAfter(60)).toBe(1_796_126_460);
  });

  test("makes identifiers of the length asked, from the bytes given", () => {
    const bytes = new Uint8Array(64).map((_, index) => index * 7);
    const fresh = Fresh.make(at, bytes);
    expect(fresh.id("evt_")).toMatch(/^evt_[A-Za-z0-9]{24}$/);
    expect(fresh.hex(40)).toMatch(/^[0-9a-f]{40}$/);
    expect(String(fresh.digits(9))).toMatch(/^[1-9]\d{8}$/);
    expect(fresh.uuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // The same bytes, the same values.
    expect(Fresh.make(at, bytes).id("evt_")).toBe(
      Fresh.make(at, bytes).id("evt_"),
    );
  });
});
