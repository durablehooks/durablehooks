/**
 * The facts the routing context records in an environment's change log.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { Connection, RoutingDefinition } from "./RoutingDefinition.ts";

/**
 * A version of an environment's routing came into force: by a whole
 * definition applied, or by one source connected to one destination
 * (`connected`). Either way `definition` is the routing whole as it now
 * stands, so a reader needs only this event to know it. The keys added
 * since the first version are optional, so rows written before them still
 * read, and a reader from before them skips them.
 */
export class RoutingApplied extends Schema.TaggedClass<RoutingApplied>()(
  "RoutingApplied",
  {
    environmentId: EnvironmentId,
    /** Counts up from 1 with every version of the environment's routing. */
    version: Schema.Int,
    occurredAt: Schema.DateTimeUtc,
    definition: RoutingDefinition,
    /**
     * The connection this version added, when it was made by connecting
     * rather than by a whole definition. Absent for a definition applied.
     */
    connected: Schema.optionalKey(Connection),
    /** Who asked, as the API labels its caller (`SetBy.ts`). */
    by: Schema.optionalKey(Schema.String),
  },
) {}

export const RoutingEvent = Schema.Union([RoutingApplied]);
export type RoutingEvent = typeof RoutingEvent.Type;
