/**
 * The port through which use cases read deliveries, keep their schedule and
 * record attempts.
 * Deliveries are created with their request, through `RequestRepository`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Attempt } from "../domain/Attempt.ts";
import type { Delivery } from "../domain/Delivery.ts";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";

export class DeliveryRepository extends Context.Service<
  DeliveryRepository,
  {
    readonly findById: (
      id: DeliveryId,
    ) => Effect.Effect<Option.Option<Delivery>, PersistenceError>;

    /** A delivery's attempts, first to last. */
    readonly attemptsOf: (
      id: DeliveryId,
    ) => Effect.Effect<ReadonlyArray<Attempt>, PersistenceError>;

    /**
     * The newest deliveries first. With `before`, only deliveries older than
     * that one.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: DeliveryId | undefined;
    }) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /**
     * Pending deliveries whose `dueAt` has passed, the longest overdue
     * first, and no more than `limit` of them.
     */
    readonly due: (query: {
      readonly now: DateTime.Utc;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /** When the next pending delivery falls due. `None` if none is pending. */
    readonly nextDue: Effect.Effect<
      Option.Option<DateTime.Utc>,
      PersistenceError
    >;

    /**
     * Stores deliveries as they now are, with the events that record the
     * change. Either all of it is stored or none of it is.
     */
    readonly save: (
      deliveries: ReadonlyArray<Delivery>,
      events: ReadonlyArray<DeliveryEvent>,
    ) => Effect.Effect<void, PersistenceError>;

    /**
     * Stores an attempt, the delivery as the attempt left it, and the events
     * that record both. Either all of it is stored or none of it is.
     */
    readonly recordAttempt: (
      delivery: Delivery,
      attempt: Attempt,
      events: ReadonlyArray<DeliveryEvent>,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/DeliveryRepository") {}
