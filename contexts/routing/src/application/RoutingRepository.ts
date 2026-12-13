/**
 * The port through which the routing use cases store an environment's
 * routing.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { AppliedRouting } from "../domain/AppliedRouting.ts";
import type { SourceName } from "../domain/Names.ts";
import type { RoutingEvent } from "../domain/RoutingEvent.ts";

export class RoutingRepository extends Context.Service<
  RoutingRepository,
  {
    /** The routing in force, or `None` when none was ever applied. */
    readonly load: Effect.Effect<
      Option.Option<AppliedRouting>,
      PersistenceError
    >;

    /**
     * Replaces the routing in force, and records the events, together or
     * not at all, and only over the version `over` (0 when none was ever
     * stored): if another write got in since that version was read, it
     * writes nothing. Says whether it wrote.
     */
    readonly save: (
      routing: AppliedRouting,
      events: ReadonlyArray<RoutingEvent>,
      over: number,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Check current source secrets in the same transaction as the version.
     * A missing secret refuses the review without retrying the write. */
    readonly saveReviewed: (
      routing: AppliedRouting,
      events: ReadonlyArray<RoutingEvent>,
      over: number,
      requiredSources: ReadonlyArray<SourceName>,
    ) => Effect.Effect<boolean | "MissingSecret", PersistenceError>;
  }
>()("@durablehooks/routing/application/RoutingRepository") {}
