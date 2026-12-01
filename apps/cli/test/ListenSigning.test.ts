/**
 * What `dh listen` says of signatures: its destinations with their signing
 * secrets and what each verifying source's deliveries carry, and each
 * delivery's verdict from the job's own header.
 */
import { describe, expect, test } from "bun:test";
import { SourceOverview, SourcesOverview } from "@durablehooks/api/Sources";
import { DestinationName } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Schema } from "effect";
import * as ListenSigning from "../src/ListenSigning.ts";

const definition = Schema.decodeUnknownSync(RoutingDefinition)({
  sources: {
    stripe: { verify: "stripe" },
    github: { verify: { as: "github", mode: "report" } },
    custom: {
      verify: {
        as: "hmac",
        algorithm: "sha256",
        encoding: "hex",
        signature: { header: "x-acme-signature" },
        timestamp: { header: "x-acme-timestamp", toleranceSeconds: 300 },
        signed: ["timestamp", { literal: "." }, "body"],
      },
    },
  },
  destinations: {
    app: { url: "http://localhost:3000/webhooks", via: "listen" },
    cloud: { url: "https://example.com/in" },
    worker: { url: "http://localhost:8787/in", via: "listen" },
  },
  connections: [
    { source: "stripe", destination: "app" },
    { source: "github", destination: "app" },
    { source: "plain", destination: "app" },
    { source: "custom", destination: "worker" },
    { source: "stripe", destination: "cloud" },
  ],
});

const app = DestinationName.make("app");
const worker = DestinationName.make("worker");

const overview = (withSecret: ReadonlyArray<string>) =>
  new SourcesOverview({
    from: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
    until: DateTime.makeUnsafe("2026-12-02T00:00:00Z"),
    sources: ["custom", "github", "plain", "stripe"].map(
      (name) =>
        new SourceOverview({
          name,
          inRouting: true,
          destinations: [],
          verify: null,
          secret: withSecret.includes(name)
            ? {
                lastFour: "9f2c",
                setAt: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
                setBy: "usr_owner",
                previous: [],
              }
            : null,
          counts: {
            received: 0,
            verified: 0,
            failed: 0,
            held: 0,
            unchecked: 0,
          },
          lastFailure: null,
        }),
    ),
  });

describe("ListenSigning", () => {
  test("a job says its webhook's verdict in x-durablehooks-verified", () => {
    expect(
      ListenSigning.verifiedOf({ "x-durablehooks-verified": "true" }),
    ).toBe("verified");
    expect(
      ListenSigning.verifiedOf({ "x-durablehooks-verified": "false" }),
    ).toBe("failed");
    expect(ListenSigning.verifiedOf({})).toBe("unchecked");
    expect(ListenSigning.verifiedWords("verified")).toBe("verified");
    expect(ListenSigning.verifiedWords("failed")).toBe("failed verification");
    expect(ListenSigning.verifiedWords("unchecked")).toBeUndefined();
  });

  test("the destinations it sends to are those via dh listen, by name", () => {
    expect(ListenSigning.listenedDestinations(definition)).toEqual([
      { name: app, url: "http://localhost:3000/webhooks" },
      { name: worker, url: "http://localhost:8787/in" },
    ]);
  });

  test("each destination, its secret, and what each verifying source carries", () => {
    expect(
      ListenSigning.lines({
        definition,
        sent: [
          {
            name: app,
            url: "http://localhost:3000/webhooks",
            secret: { _tag: "Shown", secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZI" },
          },
          {
            name: worker,
            url: "http://localhost:8787/in",
            secret: { _tag: "Shown", secret: "whsec_other" },
          },
        ],
        overview: overview(["stripe", "github", "custom"]),
      }),
    ).toEqual([
      "  app     http://localhost:3000/webhooks",
      "          Signing secret: whsec_MfKQ9r8GKYqrTwjUPD8ILPZI   (webhook-signature, Standard Webhooks)",
      "          github is verified in report mode: when it verifies, deliveries carry its X-Hub-Signature-256 as it was sent, which does not go stale; what fails is delivered as sent, marked failed.",
      "          stripe is verified: deliveries carry a fresh Stripe-Signature for your Stripe secret.",
      "  worker  http://localhost:8787/in",
      "          Signing secret: whsec_other   (webhook-signature, Standard Webhooks)",
      "          custom is verified: deliveries carry a fresh X-Acme-Signature for its secret.",
    ]);
  });

  test("a source with no secret says every webhook from it fails", () => {
    const [, , , stripe] = ListenSigning.lines({
      definition,
      sent: [
        {
          name: app,
          url: "http://localhost:3000/webhooks",
          secret: { _tag: "Shown", secret: "whsec_x" },
        },
      ],
      overview: overview(["github"]),
    });
    expect(stripe).toBe(
      "       stripe is verified: deliveries carry a fresh Stripe-Signature for your Stripe secret. It has no secret yet, so every webhook from it fails: dh secrets set stripe",
    );
  });

  test("with --json, or when it could not be read, the secret's line says how to read it", () => {
    const [withheld, unread] = (["Withheld", "Unread"] as const).map(
      (tag) =>
        ListenSigning.lines({
          definition,
          sent: [
            {
              name: app,
              url: "http://localhost:3000/webhooks",
              secret: { _tag: tag },
            },
          ],
          overview: undefined,
        })[1],
    );
    expect(withheld).toBe(
      "       Signing secret: not printed with --json; dh secrets reveal --destination app prints it   (webhook-signature, Standard Webhooks)",
    );
    expect(unread).toBe(
      "       Signing secret: could not be read just now; dh secrets reveal --destination app prints it   (webhook-signature, Standard Webhooks)",
    );
  });

  test("nothing is said when nothing goes via dh listen", () => {
    expect(
      ListenSigning.lines({ definition, sent: [], overview: undefined }),
    ).toEqual([]);
  });
});
