/** A stale consent cannot replace a subsequent routing version, even with force. */
import { expect } from "bun:test";
import { Effect } from "effect";
import { it } from "@durablehooks/testing/it";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as ObjectHarness from "./support/ObjectHarness.ts";
it.effect("confirmed routing is conditional on the reviewed version", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    const first = yield* h.client.applyRouting(
      RoutingDefinition.empty,
      false,
      0,
    );
    expect(first.version).toBe(1);
    const stale = yield* Effect.flip(
      h.client.applyRouting(RoutingDefinition.empty, true, 0),
    );
    expect(stale._tag).toBe("RoutingAhead");
    expect((yield* h.client.getRouting()).version).toBe(1);
  }),
);
