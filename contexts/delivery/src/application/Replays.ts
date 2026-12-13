/**
 * The use cases that replay deliveries by hand: one delivery, the failed
 * deliveries a filter names, or a request.
 *
 * "Retry" is automatic, and `Deliveries.recordAttempt` schedules it;
 * "replay" is by hand, and is here. A replay reopens deliveries: each is
 * another attempt at the same delivery, never a copy of it, pending again,
 * ready now, at the start of its retry schedule, and its sender is told as
 * a new delivery's is (`Announce`). A request replayed is given a delivery
 * to each destination routing sends its source to now that it has none for,
 * and its deliveries to destinations it no longer goes to are left alone.
 * Replaying a request lives here rather than in `Requests` because all but
 * the creating is reopening deliveries.
 *
 * A paused environment stores a replay and tells nobody (`Announce`): what
 * it reopens or creates is due at once, so the sweep that `Pauses.resume`
 * wakes sends it on as soon as the pause ends.
 *
 * What a replay must find first is `ReplayConditions.ts`: a request its
 * source now enforces verification for is replayed only if it was
 * verified (`RequestUnverified`), and a caller that says what a person
 * was shown is refused if any of it changed (`ReplayStale`). A delivery
 * that would not follow routing, its destination removed or moved to the
 * other sender, is never replayed by hand (`DestinationMoved`): it would
 * reach an address nobody was shown. The store
 * itself is made only over the deliveries as they were read
 * (`DeliveryRepository.replay`), so nothing that came between the read
 * and the write is overwritten.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { Delivery } from "../domain/Delivery.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  DeliveryReplayed,
} from "../domain/DeliveryEvent.ts";
import {
  type DeliveryId,
  floor as firstDeliveryIdAt,
  generate as generateDeliveryId,
} from "../domain/DeliveryId.ts";
import * as Announce from "./Announce.ts";
import { type DestinationMoved, refuseMoved } from "./DestinationMoved.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { PauseRepository } from "./PauseRepository.ts";
import {
  currentOf,
  type DeliveryExpectation,
  type DeliveryReplayPlan,
  deliveryPlanOf,
  firstChanged,
  firstMoved,
  noPolicy,
  planOf,
  type ReplayPlan,
  type ReplayPolicy,
  recipientOf,
  refusedBy,
  unchanged,
} from "./ReplayConditions.ts";
import {
  type ReplayDeliveriesQuery,
  type ReplayedBatch,
  replayBatchSize,
} from "./ReplayedBatch.ts";
import type { ReplayRequestInput } from "./ReplayRequestInput.ts";
import {
  addressChanged,
  changedMeanwhile,
  deliveryChanged,
  type ReplayStale,
  routingChanged,
} from "./ReplayStale.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import { type RequestHeld, refuseReplay } from "./RequestHeld.ts";
import { RequestRepository } from "./RequestRepository.ts";
import {
  type RequestUnverified,
  refuseUnverified,
} from "./RequestUnverified.ts";

/** What a caller of `Replays.replay` may add. */
export interface ReplayOptions {
  /** Which sources enforce verification now. Absent: none (`noPolicy`). */
  readonly policy?: ReplayPolicy | undefined;
  /**
   * The delivery as a person was shown it: refused (`ReplayStale`) if it
   * is no longer so. Absent: replayed as it is.
   */
  readonly expect?: DeliveryExpectation | undefined;
  /**
   * The person was shown its last attempt, not where a replay goes now:
   * refused (`ReplayStale`, `address`) if routing points its destination
   * at another address than that attempt went to.
   */
  readonly toLastAddress?: boolean | undefined;
}

/** What `Replays.planRequest` is given: a request and routing's reading. */
export interface PlanRequestInput {
  readonly id: ReplayRequestInput["id"];
  /** The version of routing `targets` were read from. */
  readonly routingVersion: number;
  readonly targets: ReplayRequestInput["targets"];
  readonly policy?: ReplayPolicy | undefined;
}

/** What `Replays.planDelivery` is given: a delivery and routing's reading. */
export interface PlanDeliveryInput {
  readonly id: DeliveryId;
  /** The version of routing `policy` was read from. */
  readonly routingVersion: number;
  readonly policy?: ReplayPolicy | undefined;
}

export class Replays extends Context.Service<
  Replays,
  {
    /**
     * Replays a delivery by hand, whatever its status: one that failed, one
     * that was delivered, or one waiting for a retry, which is brought
     * forward. It is pending again, ready now, at the start of its retry
     * schedule, and its sender is told as a new delivery's is. One being
     * sent right now is left as it is, and one already pending and ready
     * is only told of again. Returns the delivery as it now is. `by` is
     * who asked, kept on the replay's event (`DeliveryReplayed`). Refused
     * if its request's source now enforces verification and the request
     * was never verified (`RequestUnverified`), if it would not follow
     * routing (`DestinationMoved`), and, when `expect` says how it was
     * shown, if it is no longer so (`ReplayStale`).
     */
    readonly replay: (
      id: DeliveryId,
      by?: string,
      options?: ReplayOptions,
    ) => Effect.Effect<
      Delivery,
      | DeliveryNotFound
      | RequestUnverified
      | DestinationMoved
      | ReplayStale
      | PersistenceError
    >;

    /**
     * Replays, as `replay` does, the failed deliveries the query names,
     * newest first, at most `replayBatchSize` of them, in one write. The
     * rest are reached by calling again with `before` set to `next`.
     * One whose request `replay` would refuse as unverified is left
     * failed, and named in `withheld`; one that would not follow routing,
     * in `moved`.
     */
    readonly replayMatching: (
      query: ReplayDeliveriesQuery,
      by?: string,
      policy?: ReplayPolicy,
    ) => Effect.Effect<ReplayedBatch, ReplayStale | PersistenceError>;

    /**
     * Replays a request to each of `targets`: a delivery it already has to
     * that destination is replayed as `replay` does, and one it has none
     * for is created, now, and counted on the request. Its deliveries to
     * destinations not among the targets are left alone. Returns the
     * deliveries for the targets, as they now are, in the targets' order.
     * A held request is refused (`RequestHeld`): a replay never goes round
     * verification. Nor does one its source now enforces verification for
     * and that was never verified (`RequestUnverified`), whether it would
     * reopen a delivery or create one. Nor one whose delivery to a target
     * is for the other sender than routing has now (`DestinationMoved`).
     * With `expect`, refused unless the targets and their deliveries are
     * as shown (`ReplayStale`).
     */
    readonly replayRequest: (
      input: ReplayRequestInput,
      by?: string,
    ) => Effect.Effect<
      ReadonlyArray<Delivery>,
      | RequestNotFound
      | RequestHeld
      | RequestUnverified
      | DestinationMoved
      | ReplayStale
      | PersistenceError
    >;

    /**
     * What `replayRequest` would do now with these targets, for a person
     * to confirm: each destination, who sends it, where it is without its
     * path or query, and the delivery it has there already; and whether
     * it would be refused. Reads only.
     */
    readonly planRequest: (
      input: PlanRequestInput,
    ) => Effect.Effect<ReplayPlan, RequestNotFound | PersistenceError>;

    /**
     * What `replay` would do now with one delivery, for a person to
     * confirm: who sends it and where (an origin at most), whether that
     * is another address than its last attempt went to, and whether it
     * would be refused. Reads only.
     */
    readonly planDelivery: (
      input: PlanDeliveryInput,
    ) => Effect.Effect<DeliveryReplayPlan, DeliveryNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Replays") {
  static readonly layer = Layer.effect(
    Replays,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;
      const requests = yield* RequestRepository;
      const pauses = yield* PauseRepository;
      const announce = yield* Announce.make;
      const random = yield* SecureRandom.SecureRandom;

      /**
       * Replays deliveries, and stores with them those created for a
       * request that had none to a destination, then tells their senders.
       * The one way a replay is done, for one delivery, many, or a request.
       * Returns each delivery as it now is, in the order given, the created
       * ones last. `by` is who asked, for the events.
       */
      const reopen = Effect.fnUntraced(function* (
        existing: ReadonlyArray<Delivery>,
        given: ReadonlyArray<Delivery>,
        now: DateTime.Utc,
        by: string | undefined,
      ) {
        // Owed while nobody may be told of it: due at once, rather than
        // after a check meant for a delivery whose sender was told.
        const untold = Option.isSome(yield* pauses.pausedSince);
        const owedNow = (delivery: Delivery) =>
          untold ? delivery.untold(now) : delivery;
        const created = given.map(owedNow);
        const reopened: Array<{
          readonly read: Delivery;
          readonly next: Delivery;
        }> = [];
        const events: Array<DeliveryEvent> = [];
        const owed: Array<Delivery> = [];
        const result: Array<Delivery> = [];
        for (const delivery of existing) {
          const replay = delivery.replay(now);
          switch (replay._tag) {
            case "Reopened": {
              const reopenedNow = owedNow(replay.delivery);
              reopened.push({ read: delivery, next: reopenedNow });
              events.push(DeliveryReplayed.of(delivery, reopenedNow, now, by));
              owed.push(reopenedNow);
              result.push(reopenedNow);
              break;
            }
            // Already owed: its sender may be told again, which a claim
            // makes harmless. Nothing is stored for it.
            case "Owed":
              owed.push(delivery);
              result.push(delivery);
              break;
            // Someone is sending it: the attempt under way settles it.
            case "Sending":
              result.push(delivery);
              break;
          }
        }
        for (const delivery of created) {
          events.push(DeliveryCreated.of(delivery));
          owed.push(delivery);
          result.push(delivery);
        }
        // Nothing waits on anything outside the environment between the
        // reads above and this write, and the write is made only over the
        // deliveries as they were read, and only where none was created
        // since: whatever came between is never overwritten.
        if (events.length > 0) {
          const stored = yield* deliveries.replay({
            reopened,
            created,
            events,
          });
          if (!stored) {
            return yield* changedMeanwhile();
          }
        }
        yield* announce(owed);
        return result;
      });

      /**
       * The source that would refuse a delivery's request now, if any. Its
       * request is read only when a source enforces verification: that of
       * the delivery, or any, for a delivery made before sources were
       * copied onto deliveries, whose source only its request knows.
       */
      const refusing = Effect.fnUntraced(function* (
        delivery: Delivery,
        policy: ReplayPolicy,
      ) {
        if (
          delivery.source === null
            ? policy.enforced.length === 0
            : !policy.enforced.includes(delivery.source)
        ) {
          return undefined;
        }
        const request = yield* requests.findSummary(delivery.requestId);
        return Option.isNone(request)
          ? undefined
          : refusedBy(request.value, policy);
      });

      /**
       * Why a delivery's replay would not follow routing now, if it would
       * not: routing removed its destination, or has the other sender
       * take it. Not asked when the host gave no destinations.
       */
      const moved = (delivery: Delivery, policy: ReplayPolicy) => {
        const current = currentOf(policy, delivery.destination);
        if (current === "unknown") return undefined;
        const recipient = recipientOf(delivery, current);
        return recipient._tag === "Moved" ? recipient : undefined;
      };

      const replay = Effect.fn("Replays.replay")(function* (
        id: DeliveryId,
        by?: string,
        options?: ReplayOptions,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const found = yield* deliveries.findById(id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id });
        }
        const refusedSource = yield* refusing(
          found.value,
          options?.policy ?? noPolicy,
        );
        if (refusedSource !== undefined) {
          return yield* refuseUnverified(found.value.requestId, refusedSource);
        }
        const policy = options?.policy ?? noPolicy;
        const away = moved(found.value, policy);
        if (away !== undefined) {
          return yield* refuseMoved(
            found.value.destination,
            away.reason,
            found.value.via,
          );
        }
        if (
          options?.expect !== undefined &&
          !unchanged(found.value, options.expect)
        ) {
          return yield* deliveryChanged(found.value.destination);
        }
        if (options?.toLastAddress === true) {
          const current = currentOf(policy, found.value.destination);
          if (
            current !== "unknown" &&
            current !== undefined &&
            current.url !== found.value.url
          ) {
            return yield* addressChanged(found.value.destination);
          }
        }
        const [replayed = found.value] = yield* reopen(
          [found.value],
          [],
          yield* DateTime.now,
          by,
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": replayed.status,
        });
        return replayed;
      });

      const replayMatching = Effect.fn("Replays.replayMatching")(function* (
        query: ReplayDeliveriesQuery,
        by?: string,
        policy: ReplayPolicy = noPolicy,
      ) {
        // One more than a batch says whether another is left.
        const rows = yield* deliveries.list({
          limit: replayBatchSize + 1,
          before: query.before,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          destination: query.destination,
        });
        const batch = rows.slice(0, replayBatchSize);
        const allowed: Array<Delivery> = [];
        const withheld: Array<DeliveryId> = [];
        const left: Array<DeliveryId> = [];
        for (const delivery of batch) {
          if ((yield* refusing(delivery, policy)) !== undefined) {
            withheld.push(delivery.id);
          } else if (moved(delivery, policy) !== undefined) {
            left.push(delivery.id);
          } else {
            allowed.push(delivery);
          }
        }
        yield* reopen(allowed, [], yield* DateTime.now, by);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.replay.count": allowed.length,
        });
        const last = batch.at(-1);
        return {
          replayed: allowed.map((delivery) => delivery.id),
          next: rows.length > replayBatchSize && last ? last.id : null,
          withheld,
          moved: left,
        };
      });

      const replayRequest = Effect.fn("Replays.replayRequest")(function* (
        input: ReplayRequestInput,
        by?: string,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.request.id": input.id,
        });
        const request = yield* requests.findSummary(input.id);
        if (Option.isNone(request)) {
          return yield* new RequestNotFound({ id: input.id });
        }
        // Nothing is delivered round a failed check, nor round one turned
        // on since it arrived.
        if (request.value.held) {
          return yield* refuseReplay(input.id);
        }
        const refusedSource = refusedBy(
          request.value,
          input.policy ?? noPolicy,
        );
        if (refusedSource !== undefined) {
          return yield* refuseUnverified(input.id, refusedSource);
        }
        const now = yield* DateTime.now;
        const owned = yield* deliveries.ofRequest(input.id);
        // Reopened, a delivery for the other sender would go to the
        // address it had, not where routing sends the destination now.
        const away = firstMoved(input.targets, owned);
        if (away !== undefined) {
          return yield* refuseMoved(away.destination, "moved", away.via);
        }
        if (input.expect !== undefined) {
          const changed = firstChanged(input.targets, owned, input.expect);
          if (changed !== undefined) {
            return yield* changed === ""
              ? routingChanged()
              : deliveryChanged(changed);
          }
        }
        const existing: Array<Delivery> = [];
        const created: Array<Delivery> = [];
        for (const target of input.targets) {
          const already = owned.find(
            (delivery) => delivery.destination === target.destination,
          );
          if (already !== undefined) {
            existing.push(already);
            continue;
          }
          created.push(
            Delivery.create({
              id: yield* generateDeliveryId.pipe(
                Effect.provideService(SecureRandom.SecureRandom, random),
              ),
              environmentId: request.value.environmentId,
              requestId: request.value.id,
              source: request.value.source,
              target,
              at: now,
            }),
          );
        }
        const result = yield* reopen(existing, created, now, by);
        // In the targets' order, whichever were replayed or created.
        return input.targets.flatMap((target) =>
          result.filter(
            (delivery) => delivery.destination === target.destination,
          ),
        );
      });

      const planRequest = Effect.fn("Replays.planRequest")(function* (
        input: PlanRequestInput,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.request.id": input.id,
        });
        const request = yield* requests.findSummary(input.id);
        if (Option.isNone(request)) {
          return yield* new RequestNotFound({ id: input.id });
        }
        return planOf({
          routingVersion: input.routingVersion,
          request: request.value,
          targets: input.targets,
          owned: yield* deliveries.ofRequest(input.id),
          policy: input.policy ?? noPolicy,
          now: yield* DateTime.now,
        });
      });

      const planDelivery = Effect.fn("Replays.planDelivery")(function* (
        input: PlanDeliveryInput,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": input.id,
        });
        const found = yield* deliveries.findById(input.id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id: input.id });
        }
        const policy = input.policy ?? noPolicy;
        return deliveryPlanOf({
          routingVersion: input.routingVersion,
          delivery: found.value,
          unverified: (yield* refusing(found.value, policy)) !== undefined,
          current: currentOf(policy, found.value.destination),
          now: yield* DateTime.now,
        });
      });

      return Replays.of({
        replay,
        replayMatching,
        replayRequest,
        planRequest,
        planDelivery,
      });
    }),
  );
}
