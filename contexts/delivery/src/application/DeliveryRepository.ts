/**
 * The port through which use cases read deliveries, find work for a sender,
 * keep their schedule and record attempts.
 * Deliveries are created with their request, through `RequestRepository`,
 * and later only by a replay of the request, through `replay` here.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Attempt } from "../domain/Attempt.ts";
import type { Delivery, DeliveryStatus } from "../domain/Delivery.ts";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import type { RequestId } from "../domain/RequestId.ts";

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
     * that one; with `notBefore`, none older than that identifier.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: DeliveryId | undefined;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus | undefined;
      readonly destination: string | undefined;
    }) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /**
     * How many deliveries are in `status` now, narrowed as `list` is, but
     * no more than `limit`: the count stops there, never reading on.
     */
    readonly count: (query: {
      readonly limit: number;
      readonly notBefore: DeliveryId | undefined;
      readonly status: DeliveryStatus;
      readonly destination: string | undefined;
    }) => Effect.Effect<number, PersistenceError>;

    /** Every delivery a request was given, in the order they were created. */
    readonly ofRequest: (
      id: RequestId,
    ) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /**
     * How many deliveries each of these requests has in each state. A
     * request with no deliveries is not in the answer.
     */
    readonly countsByRequest: (ids: ReadonlyArray<RequestId>) => Effect.Effect<
      ReadonlyMap<
        RequestId,
        {
          readonly pending: number;
          readonly delivered: number;
          readonly failed: number;
        }
      >,
      PersistenceError
    >;

    /** How many deliveries are pending now. */
    readonly pendingCount: Effect.Effect<number, PersistenceError>;

    /**
     * Pending deliveries whose `dueAt` has passed, the longest overdue
     * first, and no more than `limit` of them.
     */
    readonly due: (query: {
      readonly now: DateTime.Utc;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /**
     * The oldest pending delivery that goes `via: "listen"` and that nobody
     * holds at `now`, whatever its `dueAt`. `None` if there is none. Its
     * `readyAt` is not read: a machine's delivery is never retried, so it
     * is ready from the moment it is pending (created, or replayed).
     */
    readonly oldestForMachine: (
      now: DateTime.Utc,
    ) => Effect.Effect<Option.Option<Delivery>, PersistenceError>;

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
     * Stores what a replay did, with the events that record it: deliveries
     * it reopened, as they now are, and deliveries it created for requests
     * that did not have one to that destination. Each created delivery is
     * counted on its request, so a request routing had sent nowhere is no
     * longer among those with no delivery. Either all of it is stored or
     * none of it is.
     */
    readonly replay: (input: {
      readonly reopened: ReadonlyArray<Delivery>;
      readonly created: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
    }) => Effect.Effect<void, PersistenceError>;

    /**
     * Stores an attempt, the delivery as the attempt left it, and the events
     * that record both, and counts the attempt at `at`, when it was
     * recorded. Either all of it is stored or none of it is.
     */
    readonly recordAttempt: (
      delivery: Delivery,
      attempt: Attempt,
      at: DateTime.Utc,
      events: ReadonlyArray<DeliveryEvent>,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/DeliveryRepository") {}
