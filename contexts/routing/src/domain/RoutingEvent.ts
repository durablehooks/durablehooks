/**
 * The facts the routing context records in an environment's change log.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { RoutingDefinition } from "./RoutingDefinition.ts";

/** An environment's routing was replaced with a new definition. */
export class RoutingApplied extends Schema.TaggedClass<RoutingApplied>()(
  "RoutingApplied",
  {
    environmentId: EnvironmentId,
    /** Counts up from 1 with every definition applied to the environment. */
    version: Schema.Int,
    occurredAt: Schema.DateTimeUtc,
    definition: RoutingDefinition,
  },
) {}

export const RoutingEvent = Schema.Union([RoutingApplied]);
export type RoutingEvent = typeof RoutingEvent.Type;
