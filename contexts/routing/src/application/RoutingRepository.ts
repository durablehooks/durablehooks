/**
 * The port through which the routing use cases store an environment's
 * routing.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { RoutingEvent } from "../domain/RoutingEvent.ts";
import type { AppliedRouting } from "./Routing.ts";

export class RoutingRepository extends Context.Service<
  RoutingRepository,
  {
    /** The routing in force, or `None` when none was ever applied. */
    readonly load: Effect.Effect<
      Option.Option<AppliedRouting>,
      PersistenceError
    >;

    /**
     * Replaces the routing in force, and records the events, together or not
     * at all.
     */
    readonly save: (
      routing: AppliedRouting,
      events: ReadonlyArray<RoutingEvent>,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/routing/application/RoutingRepository") {}
