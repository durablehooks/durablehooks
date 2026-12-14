/**
 * Routing changed one connection at a time, as the object keeps it beside
 * routing applied whole (docs/definition.md, "Routing"): a destination
 * connected is delivered to, connecting it again changes nothing, a name
 * taken by another URL is refused, and a file that leaves out what was
 * connected is refused unless forced. Asked as the API asks, by `anyone`
 * with sign-in off. On the harness (`support/ObjectHarness.ts`).
 */
import { expect } from "bun:test";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { DestinationUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";

const connect = (source: string, destination: string, url?: string) => ({
  source: SourceName.make(source),
  destination: DestinationName.make(destination),
  ...(url === undefined ? {} : { url: DestinationUrl.make(url) }),
  by: "anyone",
});

it.effect(
  "a destination connected one at a time is delivered to, and a file applied whole may not leave it out unless forced",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      const hooks = urlOf("hooks", "/connected");
      h.destinations.answer(urlOf("app"), Destinations.ok);
      h.destinations.answer(hooks, Destinations.ok);

      // Connected: a new destination, and `hello` sent to it.
      const connected = yield* h.client.connectDestination(
        connect("hello", "hooks", hooks),
      );
      const received = yield* h.receive("/hello");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const delivered = yield* h.settled(deliveryId);

      expect(connected.version).toBe(2);
      expect(connected.created).toBe(true);
      expect(connected.added.destinations.map(String)).toEqual(["hooks"]);
      expect(connected.added.connections).toMatchObject([
        { source: "hello", destination: "hooks" },
      ]);
      // What was applied whole is still there beside it.
      expect(connected.definition.connections).toHaveLength(2);
      expect(delivered.delivery.destination).toBe("hooks");
      expect(delivered.delivery.status).toBe("delivered");
      expect(delivered.attempts[0]?.url).toBe(hooks);

      // The same again changes nothing.
      const again = yield* h.client.connectDestination(
        connect("hello", "hooks", hooks),
      );
      expect(again.version).toBe(2);
      expect(again.created).toBe(false);

      // A name taken, by another URL: refused, and nothing changes.
      const taken = yield* h.client
        .connectDestination(
          connect("github", "hooks", urlOf("hooks", "/elsewhere")),
        )
        .pipe(Effect.flip);
      expect(taken).toMatchObject({ _tag: "DestinationExists", name: "hooks" });

      // A file that leaves it out: refused, naming it, and nothing changes.
      const file = routingTo({ app: urlOf("app") });
      const ahead = yield* h.client.applyRouting(file).pipe(Effect.flip);
      const unchanged = yield* h.client.getRouting();
      expect(ahead).toMatchObject({
        _tag: "RoutingAhead",
        version: 2,
        destinations: [{ name: "hooks", url: hooks, via: "dispatch" }],
        connections: [{ source: "hello", destination: "hooks" }],
      });
      expect(unchanged.version).toBe(2);

      // A file that has it: applied, and nothing is added outside it.
      const caughtUp = yield* h.client.applyRouting(
        routing({
          destinations: {
            app: { url: urlOf("app") },
            hooks: { url: hooks },
          },
          connections: [
            { source: "stripe", destination: "app" },
            { source: "hello", destination: "hooks" },
          ],
        }),
      );
      expect(caughtUp.version).toBe(3);
      expect(caughtUp.added.destinations).toEqual([]);
      expect(caughtUp.added.connections).toEqual([]);

      // Connected again, then forced: the file replaces routing, and what
      // was connected is gone.
      yield* h.client.connectDestination(connect("github", "hooks"));
      const forced = yield* h.client.applyRouting(file, true);
      expect(forced.version).toBe(5);
      expect(Object.keys(forced.definition.destinations)).toEqual(["app"]);
      expect(forced.added.connections).toEqual([]);
    }),
);

it.effect(
  "a provider reservation enforces verification immediately and survives a stale config",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const input = {
        ...connect("sales", "billing", urlOf("billing")),
        verify: "polar" as const,
        exclusive: true,
      };
      const applied = yield* h.client.connectDestination(input);
      expect((yield* h.receive("/sales")).held).toBe(true);
      expect(
        (yield* Effect.flip(h.client.connectDestination(input)))._tag,
      ).toBe("SourceExists");
      const changed = yield* Effect.flip(
        h.client.connectDestination({
          ...input,
          exclusive: false,
          verify: "github",
        }),
      );
      expect(changed._tag).toBe("SourceExists");
      const old = routing({ ...applied.definition, sources: {} });
      expect(yield* Effect.flip(h.client.applyRouting(old))).toMatchObject({
        _tag: "RoutingAhead",
        sources: [{ name: "sales", verify: "polar" }],
      });
      const secret = {
        source: "sales",
        secret: Redacted.make(
          "whsec_" + Buffer.alloc(32, 1).toString("base64"),
        ),
        keepPreviousSeconds: 0,
        initial: true,
        setBy: "anyone",
      };
      yield* h.client.setSourceSecret(secret);
      expect((yield* Effect.flip(h.client.setSourceSecret(secret)))._tag).toBe(
        "InvalidSecret",
      );
      expect(
        (yield* h.client.applyRouting(applied.definition)).added.sources,
      ).toBeUndefined();
    }),
);

it.effect(
  "a reviewed dashboard apply protects additions against an older file",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const old = routingTo({ app: urlOf("app") });
      const previous = yield* h.client.applyRouting(old);
      yield* h.client.applyRouting({
        expectedVersion: previous.version,
        protectAdditions: true,
        definition: routingTo({ app: urlOf("app"), hooks: urlOf("hooks") }),
      });
      expect(yield* Effect.flip(h.client.applyRouting(old))).toMatchObject({
        _tag: "RoutingAhead",
        destinations: [{ name: "hooks" }],
        connections: [{ source: "stripe", destination: "hooks" }],
      });
    }),
);
