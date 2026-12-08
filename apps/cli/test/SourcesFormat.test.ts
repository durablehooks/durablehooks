/**
 * How a source's verification is told: in words, read from routing as the
 * service reads it; what `dh apply` warns of, as docs/signatures.md shows
 * it; and the sources `dh routing` lists, which are none when routing has
 * no `sources`.
 */
import { describe, expect, test } from "bun:test";
import {
  SourceOverview,
  SourcesOverview,
  type SourceVerify,
} from "@durablehooks/api/Sources";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Option, Schema } from "effect";
import * as SourcesFormat from "../src/SourcesFormat.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);

const definition = decode({
  sources: {
    stripe: { verify: "stripe" },
    github: { verify: { as: "github", mode: "report" } },
    gitlab: { verify: { as: "token", header: "x-gitlab-token" } },
    quiet: {},
  },
  destinations: { app: { url: "http://localhost:3000/webhooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});

const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");

const source = (
  name: string,
  verify: SourceVerify | null,
  secret: boolean,
): SourceOverview =>
  new SourceOverview({
    name,
    inRouting: true,
    destinations: [],
    verify,
    secret: secret
      ? { lastFour: "9f2c", setAt: at, setBy: "u_1", previous: [] }
      : null,
    counts: { received: 0, verified: 0, failed: 0, held: 0, unchecked: 0 },
    lastFailure: null,
  });

const verifies = SourcesFormat.verifiesIn(definition);
const stripe = verifies.get("stripe");
const github = verifies.get("github");
const gitlab = verifies.get("gitlab");

describe("SourcesFormat.verifiesIn", () => {
  test("is every source that verifies, read with the registry", () => {
    expect([...verifies.keys()].sort()).toEqual(["github", "gitlab", "stripe"]);
    expect(stripe?.preset?.title).toBe("Stripe");
    expect(github?.mode).toBe("report");
    expect(gitlab?.preset).toBeNull();
    expect(SourcesFormat.verifyIn(definition, "quiet")).toEqual(Option.none());
    expect(SourcesFormat.verifyIn(definition, "linear")).toEqual(Option.none());
  });

  test("says a preset by its name and a pattern by what it is", () => {
    expect(stripe && SourcesFormat.verifyWords(stripe)).toBe(
      "verifies as stripe",
    );
    expect(gitlab && SourcesFormat.verifyWords(gitlab)).toBe(
      "verifies with a shared token",
    );
  });
});

describe("SourcesFormat.applyWarnings", () => {
  test("warns of a source with no secret, as the doc shows, and of report mode", () => {
    const overview = new SourcesOverview({
      from: at,
      until: at,
      sources: [
        source("github", github ?? null, false),
        source("gitlab", gitlab ?? null, true),
        source("linear", null, false),
        source("shopify", { ...(github as SourceVerify) }, true),
        source("stripe", stripe ?? null, false),
      ],
    });

    expect(SourcesFormat.applyWarnings(overview)).toEqual([
      "Warning: github has no secret; its webhooks will fail verification (report mode). Set one: dh secrets set github",
      "Warning: shopify is in report mode; webhooks that fail verification are delivered.",
      "Warning: stripe has no secret; its webhooks will be held. Set one: dh secrets set stripe",
    ]);
  });
});

describe("SourcesFormat.routingSources", () => {
  test("lists each source routing says something of, as written, and how it verifies", () => {
    expect(SourcesFormat.routingSources(definition)).toEqual([
      "",
      "Sources",
      "  stripe  verifies as stripe",
      "  github  verifies as github, report mode",
      "  gitlab  verifies with a shared token",
      "  quiet   does not verify",
    ]);
  });

  test("is nothing for routing with no sources", () => {
    expect(
      SourcesFormat.routingSources(
        decode({ destinations: {}, connections: [] }),
      ),
    ).toEqual([]);
  });
});
