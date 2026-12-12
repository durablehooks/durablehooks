/** Check the SDK upgrade path and the outcomes visible to a webhook receiver. */
import { expect, expectTypeOf, test } from "bun:test";
import type { Subscription } from "@distilled.cloud/polar/polar";
import {
  polarFixtures,
  type subscription,
} from "../../packages/fixtures/src/providers/Polar.ts";
import * as Fresh from "../../packages/fixtures/src/Fresh.ts";
import { catalogue } from "./Catalogue.ts";

import { it } from "@durablehooks/testing/it";
import { setup } from "../../apps/api/src/ProviderHooks.ts";
import * as ObjectHarness from "../../apps/environment/test/support/ObjectHarness.ts";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { DestinationUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { routing, urlOf } from "../../apps/environment/test/support/Routes.ts";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SecureRandom } from "effect/crypto";
import { DateTime, Effect, Redacted } from "effect";
import { providers, run } from "./Proof.ts";
import { polar } from "./Polar.ts";
import { github } from "./GitHub.ts";
import { simulate } from "./Simulator.ts";

import data from "../../packages/api/src/catalogue.json" with { type: "json" };

test("Distilled event names include quoted keys and match the reviewed catalogue", async () => {
  const actual = await catalogue();
  expect(actual.github.events).toContain("project-v2");
  expect(actual.polar.events).toContain("subscription.cycled");
  expect(actual.polar.versions).toContain("2026-10");
  expect(actual).toEqual(data);
});

test("Polar examples match the SDK subscription and link the same customer, product and organization", () => {
  expectTypeOf<ReturnType<typeof subscription>>().toMatchTypeOf<Subscription>();
  const at = DateTime.makeUnsafe("2026-12-12T12:00:00Z");
  for (const fixture of polarFixtures) {
    const built = fixture.build(Fresh.make(at, new Uint8Array([1, 2, 3])));
    const event = JSON.parse(built.body) as {
      type: string;
      api_version: string;
      data: Subscription;
    };
    expect(event.type).toBe(fixture.event);
    expect(event.api_version).toBe(built.headers["webhook-api-version"]!);
    const data = event.data;
    expect(data.customer_id).toBe(data.customer.id);
    expect(data.product_id).toBe(data.product.id);
    expect(data.customer.organization_id).toBe(data.product.organization_id);
    expect(data.current_period_end).toBe("2027-01-12T12:00:00.000Z");
  }
});

for (const provider of providers) {
  it.effect(
    `${provider.title} registers each default event, holds a changed body and retries the original`,
    () =>
      Effect.gen(function* () {
        for (const event of provider.events) {
          const result = yield* run(provider, event).pipe(Effect.scoped);
          expect(result).toEqual({
            provider: provider.name,
            title: provider.title,
            endpoint: `https://ingest.example.com/in/demo/${provider.name}`,
            event,
            scheme: provider.verify,
            verification: "verified",
            altered: { held: true, deliveries: 0 },
            destination: "https://preview.example.com/hooks",
            status: "delivered",
            responses: [503, 202],
            intact: true,
          });
        }
      }),
  );
}

it.effect(
  "discovery does not opt a connection into new or unrelated events",
  () =>
    Effect.gen(function* () {
      for (const [provider, event] of [
        [polar, "subscription.paused"],
        [github, "subscription.created"],
      ] as const) {
        const failure = yield* Effect.flip(run(provider, event));
        expect(failure).toMatchObject({
          _tag: "SetupFailure",
          reason: "Unsupported event",
        });
      }
    }),
);

it.effect(
  "an uncertain provider response is private, leaves verification enforced and cannot create a duplicate",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      let posts = 0;
      const client = HttpClient.make((request) => {
        posts++;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ message: "private response" }, { status: 503 }),
          ),
        );
      });
      const source = SourceName.make("sales");
      const destination = DestinationName.make("app");
      const connect = setup(
        h.client,
        { source, destination, url: DestinationUrl.make(urlOf("app")) },
        {
          source,
          destination,
          provider: "polar",
          sandbox: true,
          token: Redacted.make("private credential"),
        },
        "https://ingest.example.com/in/demo/sales",
        "anyone",
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provide(SecureRandom.layerWebCrypto),
      );
      const failure = yield* Effect.flip(connect);
      expect(failure._tag).toBe("SetupError");
      expect((yield* h.receive("/sales")).held).toBe(true);
      expect(yield* h.client.listSecrets()).toEqual([]);
      expect((yield* Effect.flip(connect))._tag).toBe("SourceExists");
      expect(posts).toBe(1);
      expect(
        JSON.stringify([failure, yield* h.client.getRouting()]),
      ).not.toContain("private");
    }),
);

it.effect(
  "a provider response cannot finish a removed or replaced reservation",
  () =>
    Effect.gen(function* () {
      for (const replace of [false, true]) {
        const h = yield* ObjectHarness.make();
        const url = "https://ingest.example.com/in/demo/github";
        const server = simulate({ url, event: "push" });
        const source = SourceName.make("github");
        const destination = DestinationName.make("app");
        const client = HttpClient.tap(server.client, () =>
          Effect.gen(function* () {
            yield* h.client.applyRouting(
              routing({ destinations: {}, connections: [] }),
              true,
            );
            if (replace)
              yield* h.client.connectDestination({
                source,
                destination,
                verify: "github",
                url: DestinationUrl.make(urlOf("other")),
                by: "other",
              });
          }).pipe(Effect.orDie),
        );
        const failure = yield* setup(
          h.client,
          { source, destination, url: DestinationUrl.make(urlOf("app")) },
          {
            source,
            destination,
            provider: "github",
            repository: "example/demo",
            token: github.token,
            events: ["push"],
          },
          url,
          "anyone",
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provide(SecureRandom.layerWebCrypto),
          Effect.flip,
        );
        expect(server.sender()).toBeDefined();
        expect(failure._tag).toBe("SetupError");
        expect(yield* h.client.listSecrets()).toEqual([]);
      }
    }),
);
