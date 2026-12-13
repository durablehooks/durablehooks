/** A stale consent cannot replace a subsequent routing version, even with force. */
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
