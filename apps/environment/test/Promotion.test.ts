/** A stale consent cannot replace a subsequent routing version, even with force. */
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { routing, urlOf } from "./support/Routes.ts";
import { expect } from "bun:test";
import {
  RoutingDefinitionWire,
  RoutingWriteWire,
} from "../src/EnvironmentRpc.ts";
import { Effect, Option, Schema } from "effect";
import { it } from "@durablehooks/testing/it";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as ObjectHarness from "./support/ObjectHarness.ts";
it.effect("confirmed routing is conditional on the reviewed version", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const write = { definition: RoutingDefinition.empty, expectedVersion: 0 };
    // A host from before reviewed apply must reject the RPC argument.
    const wire = Schema.encodeSync(RoutingWriteWire)(write);
    expect(
      Option.isNone(Schema.decodeUnknownOption(RoutingDefinitionWire)(wire)),
    ).toBe(true);
    const first = yield* h.client.applyRouting(write);
    expect(first.version).toBe(1);
    const stale = yield* Effect.flip(h.client.applyRouting(write, true));
    expect(stale._tag).toBe("RoutingAhead");
    expect((yield* h.client.getRouting()).version).toBe(1);
  }),
);

it.effect(
  "reviewed apply requires current source secrets even with force",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const definition = routing({
        sources: { stripe: { verify: "stripe" } },
        destinations: { app: { url: urlOf("app") } },
        connections: [{ source: "stripe", destination: "app" }],
      });
      const set = h.client.setSourceSecret({
        source: "stripe",
        secret: SigningSecret.make("whsec_synthetic_test_1234"),
        keepPreviousSeconds: 0,
        setBy: "anyone",
      });
      yield* set;
      const expectedVersion = (yield* h.client.getRouting()).version;
      const write = { definition, expectedVersion };
      yield* h.client.removeSourceSecret("stripe");
      const refused = yield* Effect.flip(h.client.applyRouting(write, true));
      expect(refused).toMatchObject({
        _tag: "RoutingAhead",
        version: expectedVersion,
      });
      expect((yield* h.client.getRouting()).version).toBe(expectedVersion);
      yield* set;
      expect((yield* h.client.applyRouting(write)).version).toBe(
        expectedVersion + 1,
      );
    }),
);
