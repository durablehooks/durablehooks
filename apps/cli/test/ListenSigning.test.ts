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
/** Listening to a local stack: what a suggested command names. */
const target = { environment: "env_local", flags: "-e env_local --local" };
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
        target,
      }),
    ).toEqual([
      "  app     http://localhost:3000/webhooks",
      "          Signing secret: whsec_MfKQ9r8GKYqrTwjUPD8ILPZI   (webhook-signature, Standard Webhooks)",
      "          github: verified ones carry its X-Hub-Signature-256 as sent; failed ones go as sent (report mode)",
      "          stripe: deliveries carry a fresh Stripe-Signature for your Stripe secret",
      "  worker  http://localhost:8787/in",
      "          Signing secret: whsec_other   (webhook-signature, Standard Webhooks)",
      "          custom: deliveries carry a fresh X-Acme-Signature for its secret",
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
      target,
    });
    expect(stripe).toBe(
      "       stripe: deliveries carry a fresh Stripe-Signature for your Stripe secret. No secret, so its webhooks fail: dh secrets set stripe",
    );
  });

  test("hidden by default and with --json, or unread, the secret's line says how to read it there", () => {
    const line = (
      tag: "Hidden" | "Unread",
      at: ListenSigning.Target = target,
    ) =>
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
        target: at,
      })[1];
    expect(line("Hidden")).toBe(
      "       Signing secret: hidden. Reveal: dh secrets reveal --destination app -e env_local --local   (webhook-signature, Standard Webhooks)",
    );
    expect(line("Unread")).toBe(
      "       Signing secret: unavailable. Try: dh secrets reveal --destination app -e env_local --local   (webhook-signature, Standard Webhooks)",
    );
    // An API that cannot be named safely in a command is described instead.
    expect(line("Hidden", { environment: "env_x", flags: undefined })).toBe(
      "       Signing secret: hidden. Reveal: dh secrets reveal --destination app, on the same API in environment env_x   (webhook-signature, Standard Webhooks)",
    );
  });

  test("a destination's address prints without its credentials, query or fragment, even with --show-secrets", () => {
    const said = ListenSigning.lines({
      definition,
      sent: [
        {
          name: app,
          url: "http://user:pw@localhost:3000/webhooks?sample=synthetic_131#t",
          secret: { _tag: "Shown", secret: "whsec_shown" },
        },
      ],
      overview: undefined,
      target,
    }).join("\n");
    expect(said).toContain("  app  http://localhost:3000/webhooks?…");
    // Asked for, the key is printed; the address still keeps its query.
    expect(said).toContain("Signing secret: whsec_shown");
    for (const secret of ["synthetic_131", "user:pw", "#t"])
      expect(said).not.toContain(secret);
  });

  test("nothing is said when nothing goes via dh listen", () => {
    expect(
      ListenSigning.lines({
        definition,
        sent: [],
        overview: undefined,
        target,
      }),
    ).toEqual([]);
  });
});
