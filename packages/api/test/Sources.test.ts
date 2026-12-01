/**
 * The sources' overview the API answers: each source routing names or a
 * webhook came from, how it verifies in the contract's own words, its
 * secret by its last four, and the day's verdicts, put together from what
 * each context says.
 */
import { describe, expect, test } from "bun:test";
import { SourceVerdicts } from "@durablehooks/delivery/application/SourceVerdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import {
  PreviousSecret,
  SecretSummary,
} from "@durablehooks/signatures/domain/SecretSummary";
import { DateTime, Schema } from "effect";
import {
  namedSources,
  overviewOf,
  SourcesOverview,
  verifyOf,
} from "../src/Sources.ts";

const definition = Schema.decodeUnknownSync(RoutingDefinition)({
  sources: {
    stripe: { verify: "stripe" },
    github: { verify: { as: "github", mode: "report" } },
    quiet: {},
  },
  destinations: { app: { url: "http://localhost:3000/hooks" } },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "linear", destination: "app" },
  ],
});

const resolve = (verify: unknown): Scheme =>
  Presets.resolve(Schema.decodeUnknownSync(Presets.Verify)(verify));

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("namedSources", () => {
  test("is every source in sources or a connection, once, by name", () => {
    expect(namedSources(definition)).toEqual([
      "github",
      "linear",
      "quiet",
      "stripe",
    ]);
  });
});

describe("verifyOf", () => {
  test("a preset with a timestamp: its title, its secret, its tolerance, made fresh", () => {
    expect(verifyOf(resolve({ as: "stripe", toleranceSeconds: 600 }))).toEqual({
      scheme: "stripe",
      pattern: "hmac",
      preset: {
        name: "stripe",
        title: "Stripe",
        secret: {
          label: Presets.presets.stripe.secret.label,
          looksLike: "whsec_...",
          foundAt: Presets.presets.stripe.secret.foundAt,
        },
      },
      mode: "enforce",
      toleranceSeconds: 600,
      goesStale: true,
    });
  });

  test("a preset with no timestamp has no tolerance, and nothing goes stale", () => {
    const github = verifyOf(resolve({ as: "github", mode: "report" }));
    expect(github.mode).toBe("report");
    expect(github.toleranceSeconds).toBeNull();
    expect(github.goesStale).toBe(false);
  });

  test("a pattern written out has no preset", () => {
    const token = verifyOf(resolve({ as: "token", header: "x-token" }));
    expect(token.scheme).toBe("token");
    expect(token.pattern).toBe("token");
    expect(token.preset).toBeNull();
  });
});

describe("overviewOf", () => {
  const verdicts = new SourceVerdicts({
    from: at("2026-12-01T00:00:00Z"),
    until: at("2026-12-02T00:00:00Z"),
    sources: [
      {
        source: "stripe",
        received: 5,
        verified: 2,
        failed: 2,
        held: 1,
        unchecked: 1,
        lastFailure: {
          requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TA"),
          at: at("2026-12-01T12:00:00Z"),
          reason: "NoMatch",
          held: true,
        },
        heldNow: { count: 100, more: true },
      },
      {
        source: "zapier",
        received: 1,
        verified: 0,
        failed: 0,
        held: 0,
        unchecked: 1,
        lastFailure: null,
        heldNow: { count: 0, more: false },
      },
    ],
  });
  const overview = overviewOf({
    definition,
    schemes: new Map([
      ["stripe", resolve("stripe")],
      ["github", resolve({ as: "github", mode: "report" })],
    ]),
    secrets: [
      new SecretSummary({
        kind: "source",
        name: "stripe",
        lastFour: "9f2c",
        setAt: at("2026-12-01T10:00:00Z"),
        setBy: "user_1",
        previous: [
          new PreviousSecret({
            lastFour: "1a2b",
            setAt: at("2026-11-30T10:00:00Z"),
            setBy: "user_1",
            acceptedUntil: at("2026-12-02T10:00:00Z"),
          }),
        ],
      }),
      // A destination's secret is not a source's, though named alike.
      new SecretSummary({
        kind: "destination",
        name: "github",
        lastFour: "zzzz",
        setAt: at("2026-12-01T10:00:00Z"),
        setBy: "durablehooks",
        previous: [],
      }),
    ],
    verdicts,
  });
  const byName = new Map(
    overview.sources.map((source) => [source.name, source]),
  );

  test("has routing's sources and those counted, by name", () => {
    expect(overview.sources.map((source) => source.name)).toEqual([
      "github",
      "linear",
      "quiet",
      "stripe",
      "zapier",
    ]);
    expect(byName.get("zapier")?.inRouting).toBe(false);
    expect(byName.get("quiet")?.inRouting).toBe(true);
    expect(overview.from).toEqual(verdicts.from);
  });

  test("says where each goes, how it verifies, and its secret", () => {
    const stripe = byName.get("stripe");
    expect(stripe?.destinations).toEqual(["app"]);
    expect(stripe?.verify?.scheme).toBe("stripe");
    expect(stripe?.secret?.lastFour).toBe("9f2c");
    expect(stripe?.secret?.previous.map((each) => each.lastFour)).toEqual([
      "1a2b",
    ]);
    expect(stripe?.unsecured).toBe(false);
    expect(stripe?.counts).toEqual({
      received: 5,
      verified: 2,
      failed: 2,
      held: 1,
      unchecked: 1,
    });
    expect(stripe?.lastFailure?.reason).toBe("NoMatch");
    expect(stripe?.heldNow).toEqual({ count: 100, more: true });

    const github = byName.get("github");
    expect(github?.destinations).toEqual([]);
    expect(github?.secret).toBeNull();
    expect(github?.unsecured).toBe(true);
    expect(github?.counts.received).toBe(0);
    expect(github?.heldNow).toEqual({ count: 0, more: false });

    expect(byName.get("linear")?.verify).toBeNull();
    expect(byName.get("linear")?.unsecured).toBe(false);
  });

  test("encodes to JSON and back, carrying no secret", () => {
    const codec = Schema.toCodecJson(SourcesOverview);
    const json = Schema.encodeSync(codec)(overview);
    expect(Schema.decodeUnknownSync(codec)(json)).toEqual(overview);
    expect(JSON.stringify(json)).not.toContain("whsec_M");
  });
});

describe("an older server's answer", () => {
  test("says no source has anything held now", () => {
    const codec = Schema.toCodecJson(SourcesOverview);
    const decoded = Schema.decodeUnknownSync(codec)({
      from: "2026-12-01T00:00:00.000Z",
      until: "2026-12-02T00:00:00.000Z",
      sources: [
        {
          name: "stripe",
          inRouting: true,
          destinations: [],
          verify: null,
          secret: null,
          counts: {
            received: 0,
            verified: 0,
            failed: 0,
            held: 0,
            unchecked: 0,
          },
          lastFailure: null,
        },
      ],
    });
    expect(decoded.sources[0]?.heldNow).toEqual({ count: 0, more: false });
  });
});
