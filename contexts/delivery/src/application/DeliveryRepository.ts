/**
 * The port through which use cases read deliveries, find work for a sender,
 * keep their schedule and record attempts.
 * Deliveries are created with their request, through `RequestRepository`,
 * and later only by a replay of the request, through `replay` here.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Attempt } from "../domain/Attempt.ts";
import type { ClaimId } from "../domain/ClaimId.ts";
import type { AttemptId } from "../domain/AttemptId.ts";
import type { Delivery, DeliveryStatus } from "../domain/Delivery.ts";
import type { DeliveryCounts } from "../domain/DeliveryCounts.ts";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import type { IssueStep } from "../domain/IssueStep.ts";
import type { RequestId } from "../domain/RequestId.ts";
import type { SentHeaders } from "../domain/SentHeaders.ts";

/** Private dispatch state, never part of a delivery returned by the public API. */
export interface WithClaim {
  readonly delivery: Delivery;
  readonly lastClaim: ClaimId | "fresh" | null;
}

export interface HandOut {
  readonly headers: SentHeaders;
  readonly claimId: ClaimId | null;
  readonly previous: WithClaim["lastClaim"];
}

export class DeliveryRepository extends Context.Service<
  DeliveryRepository,
  {
    readonly findWithClaim: (
      id: DeliveryId,
    ) => Effect.Effect<Option.Option<WithClaim>, PersistenceError>;

    readonly findById: (
      id: DeliveryId,
    ) => Effect.Effect<Option.Option<Delivery>, PersistenceError>;

    /**
     * A delivery's attempts, first to last, without their responses'
     * headers: a list stays small however many there are.
     */
    readonly attemptsOf: (
      id: DeliveryId,
    ) => Effect.Effect<ReadonlyArray<Attempt>, PersistenceError>;

    /**
     * One attempt of a delivery whole: its response's headers as far as
     * they were kept, and what its hand-out sent (`null` where that was
     * not kept). `None` when the delivery has no such attempt.
     */
    readonly attempt: (
      deliveryId: DeliveryId,
      attemptId: AttemptId,
    ) => Effect.Effect<
      Option.Option<{
        readonly attempt: Attempt;
        readonly sent: SentHeaders | null;
      }>,
      PersistenceError
    >;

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
    readonly countsByRequest: (
      ids: ReadonlyArray<RequestId>,
    ) => Effect.Effect<
      ReadonlyMap<RequestId, DeliveryCounts>,
      PersistenceError
    >;

    /** How many deliveries are pending now. */
    readonly pendingCount: Effect.Effect<number, PersistenceError>;

    /**
     * Of the `limit` pending deliveries soonest due, how many there are by
     * destination and source, and of them those with attempts behind them
     * (retrying), with the earliest `readyAt` among those (`null` when
     * none is). `more` when there were more pending than `limit`, so a
     * count may be short. Reads no more than `limit` rows however many are
     * pending.
     */
    readonly pendingByDestination: (limit: number) => Effect.Effect<
      {
        readonly rows: ReadonlyArray<{
          readonly destination: string;
          readonly source: string | null;
          readonly pending: number;
          readonly retrying: number;
          readonly nextAttemptAt: DateTime.Utc | null;
        }>;
        readonly more: boolean;
      },
      PersistenceError
    >;

    /**
     * The deliveries failed now whose last failure was at or after
     * `since`, counted by destination and source, whenever each was made:
     * one made before `since` and failed for good after it is counted, and
     * one failed then and replayed since is not, unless it failed again.
     * `more`, with no rows, when more than `limit` are, so no count is
     * known. Reads no more than `limit + 1` index entries however many
     * have failed, in the window or before it.
     */
    readonly failedByDestination: (query: {
      readonly since: DateTime.Utc;
      readonly limit: number;
    }) => Effect.Effect<
      {
        readonly rows: ReadonlyArray<{
          readonly destination: string;
          readonly source: string | null;
          readonly failed: number;
        }>;
        readonly more: boolean;
      },
      PersistenceError
    >;

    /**
     * The latest attempt at `destination`, whichever of its deliveries it
     * was of: the one that started last. `None` if none of its deliveries
     * has been tried. One lookup, kept as attempts are recorded; for a
     * destination tried only before that was kept, the last attempt of
     * its newest delivery that has had one.
     */
    readonly lastAttemptTo: (
      destination: string,
    ) => Effect.Effect<Option.Option<Attempt>, PersistenceError>;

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
     * pending, `via: "listen"`, held by nobody, and ready less than
     * `maxWaitForMachine` ago, whatever its `dueAt`. `None` if there is
     * none. A machine's delivery is never retried, so it is ready from the
     * moment it is pending (created, or replayed), and its `readyAt` is
     * only where its hour starts.
     */
    readonly oldestForMachine: (
      now: DateTime.Utc,
    ) => Effect.Effect<Option.Option<WithClaim>, PersistenceError>;

    /** Whether a listener still holds an unexpired job without a claim ID. */
    readonly hasLegacyInFlight: (
      now: DateTime.Utc,
    ) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Every pending delivery a machine sends, oldest first, whoever holds
     * it and however long it has waited. They are few: a machine takes
     * them as they come, and the sweep gives up on those it does not.
     */
    readonly pendingForMachine: Effect.Effect<
      ReadonlyArray<Delivery>,
      PersistenceError
    >;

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
     * events are not stored. Answers the deliveries that were stored. Either
     * all of that is stored or none of it is.
     *
     * For a caller that read deliveries, then waited on something outside
     * the environment before writing them: a claim or an attempt that came
     * in meanwhile is kept, not overwritten with what was read before it.
     * The sweep, around the queue; a hand-out, around signing, where it is
     * also what lets only one of two hand-outs of a delivery claim it.
     *
     * A hand-out gives `handedOut`, what it sent beside the request's own
     * headers, kept with the delivery until its attempt is recorded,
     * which takes it (`recordAttempt`).
     */
    readonly saveIfUnchanged: (
      changes: ReadonlyArray<{
        readonly read: Delivery;
        readonly next: Delivery;
        readonly events: ReadonlyArray<DeliveryEvent>;
        readonly handedOut?: HandOut;
      }>,
    ) => Effect.Effect<ReadonlyArray<DeliveryId>, PersistenceError>;

    /**
     * Stores what a replay did, with the events that record it: deliveries
     * it reopened, as they now are, and deliveries it created for requests
     * that did not have one to that destination. Each created delivery is
     * counted on its request, so a request routing had sent nowhere is no
     * longer among those with no delivery. Either all of it is stored or
     * none of it is.
     *
     * Only over what was read: each reopened delivery is stored only if it
     * is still as `read` was, and each created one only if its request has
     * none to that destination yet. If any is not, nothing is stored and
     * the answer is false, so a replay never overwrites what came between
     * its read and its write.
     */
    readonly replay: (input: {
      readonly reopened: ReadonlyArray<{
        readonly read: Delivery;
        readonly next: Delivery;
      }>;
      readonly created: ReadonlyArray<Delivery>;
      readonly events: ReadonlyArray<DeliveryEvent>;
    }) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Stores an attempt, the delivery as the attempt left it, and the events
     * that record both, and counts the attempt at `at`, when it was
     * recorded. Either all of it is stored or none of it is.
     *
     * The attempt takes what the delivery's last hand-out sent
     * (`saveIfUnchanged`'s `handedOut`), which the delivery then no longer
     * holds: an attempt no hand-out came before (the sweep giving up a
     * delivery no machine took) sent nothing. A response's headers are
     * kept beside the attempt's outcome, read only by `attempt`.
     *
     * What the attempt did to its destination's issues (`issues`) is
     * stored with it: the issues as they now are, the delivery remembered
     * among those an issue counted, and the issues' events in the log.
     * Returns false and writes nothing if another claim or settlement won.
     */
    readonly recordAttempt: (
      before: WithClaim,
      delivery: Delivery,
      attempt: Attempt,
      at: DateTime.Utc,
      events: ReadonlyArray<DeliveryEvent>,
      issues: IssueStep,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/delivery/application/DeliveryRepository") {}
