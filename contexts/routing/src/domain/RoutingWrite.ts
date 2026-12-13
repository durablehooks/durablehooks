/** A reviewed write travels intact over HTTP and RPC. An older peer expects
 * destinations and connections at the top level, so it cannot silently
 * discard the version and accept a reviewed write as an ordinary apply. */
import { Schema } from "effect";
import { RoutingDefinition } from "./RoutingDefinition.ts";

export const RoutingWrite = Schema.Union([
  Schema.Struct({
    expectedVersion: Schema.Int,
    protectAdditions: Schema.optionalKey(Schema.Boolean),
    definition: RoutingDefinition,
  }),
  RoutingDefinition,
]);
export type RoutingWrite = typeof RoutingWrite.Type;
