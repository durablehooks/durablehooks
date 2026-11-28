/**
 * The port through which use cases read deliveries, find work for a sender,
 * keep their schedule and record attempts.
 * Deliveries are created with their request, through `RequestRepository`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Attempt } from "../domain/Attempt.ts";
import type { Delivery, DeliveryStatus } from "../domain/Delivery.ts";
import type { DeliveryCounts } from "../domain/DeliveryCounts.ts";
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

    /** Every delivery a request was given, in the order they were created. */
    readonly ofRequest: (
      id: RequestId,
    ) => Effect.Effect<ReadonlyArray<Delivery>, PersistenceError>;

    /**
     * How many deliveries each of these requests has in each state. A
     * request with no deliveries is not in the answer.
     */
    readonly countsByRequest: (
      ids: ReadonlyArray<RequestId>,
    ) => Effect.Effect<
      ReadonlyMap<RequestId, DeliveryCounts>,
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
     * The oldest delivery a machine may take at `now` (`Delivery.isTakeable`):
     * pending, `via: "listen"`, held by nobody, and younger than
     * `maxWaitForMachine`, whatever its `dueAt`. `None` if there is none.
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
     * Stores each change only where the delivery is still stored as it was
     * `read`: in the same state, with the same claim, schedule and count of
     * attempts. A delivery that changed since is left as it now is, and its
     * event is not stored. Answers the deliveries that were stored. Either
     * all of that is stored or none of it is.
     *
     * For a caller that read deliveries, then waited on something outside
     * the environment before writing them: a claim or an attempt that came
     * in meanwhile is kept, not overwritten with what was read before it.
     */
    readonly saveIfUnchanged: (
      changes: ReadonlyArray<{
        readonly read: Delivery;
        readonly next: Delivery;
        readonly event: DeliveryEvent;
      }>,
    ) => Effect.Effect<ReadonlyArray<DeliveryId>, PersistenceError>;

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
