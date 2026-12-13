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
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { Delivery } from "../domain/Delivery.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  DeliveryReplayed,
  DeliveryRetargeted,
} from "../domain/DeliveryEvent.ts";
import {
  type DeliveryId,
  floor as firstDeliveryIdAt,
  generate as generateDeliveryId,
} from "../domain/DeliveryId.ts";
import * as Announce from "./Announce.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { PauseRepository } from "./PauseRepository.ts";
import {
  type ReplayDeliveriesQuery,
  type ReplayedBatch,
  replayBatchSize,
} from "./ReplayedBatch.ts";
import type { ReplayRequestInput } from "./ReplayRequestInput.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import { type RequestHeld, refuseReplay } from "./RequestHeld.ts";
import { RequestRepository } from "./RequestRepository.ts";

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
     * who asked, kept on the replay's event (`DeliveryReplayed`).
     */
    readonly replay: (
      id: DeliveryId,
      by?: string,
    ) => Effect.Effect<Delivery, DeliveryNotFound | PersistenceError>;

    /**
     * Replays, as `replay` does, the failed deliveries the query names,
     * newest first, at most `replayBatchSize` of them, in one write. The
     * rest are reached by calling again with `before` set to `next`.
     */
    readonly replayMatching: (
      query: ReplayDeliveriesQuery,
      by?: string,
    ) => Effect.Effect<ReplayedBatch, PersistenceError>;

    /**
     * Replays a request to each of `targets`: a delivery it already has to
     * that destination is replayed as `replay` does, and one it has none
     * for is created, now, and counted on the request. Its deliveries to
     * destinations not among the targets are left alone. Returns the
     * deliveries for the targets, as they now are, in the targets' order.
     * A held request is refused (`RequestHeld`): a replay never goes round
     * verification.
     */
    readonly replayRequest: (
      input: ReplayRequestInput,
      by?: string,
    ) => Effect.Effect<
      ReadonlyArray<Delivery>,
      RequestNotFound | RequestHeld | PersistenceError
    >;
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
        targets?: ReplayRequestInput["targets"],
      ) {
        // Owed while nobody may be told of it: due at once, rather than
        // after a check meant for a delivery whose sender was told.
        const untold = Option.isSome(yield* pauses.pausedSince);
        const owedNow = (delivery: Delivery) =>
          untold ? delivery.untold(now) : delivery;
        const created = given.map(owedNow);
        const reopened: Array<Delivery> = [];
        const events: Array<DeliveryEvent> = [];
        const owed: Array<Delivery> = [];
        const result: Array<Delivery> = [];
        for (const delivery of existing) {
          const replay = delivery.replay(now);
          // Only explicit request replay selects today's subscribers. Never
          // change the authorization of an attempt already in flight.
          const target = targets?.find(
            (t) => t.destination === delivery.destination,
          );
          if (
            replay._tag !== "Sending" &&
            target &&
            target.via === delivery.via &&
            (target.queuedVersion !== undefined ||
              delivery.queuedVersion !== undefined)
          ) {
            // An explicit request replay chooses the action and its
            // subscriber snapshot together, including a switch back to HTTP.
            const {
              queuedVersion: _,
              queuedSubscribers: _names,
              ...base
            } = replay._tag === "Owed" ? delivery : replay.delivery;
            const next = owedNow(
              new Delivery({
                ...base,
                url: target.url,
                timeoutSeconds: target.timeoutSeconds,
                ...(target.queuedVersion !== undefined &&
                target.queuedSubscribers !== undefined
                  ? {
                      queuedVersion: target.queuedVersion,
                      queuedSubscribers: target.queuedSubscribers,
                    }
                  : {}),
              }),
            );
            if (
              delivery.url !== next.url ||
              delivery.timeoutSeconds !== next.timeoutSeconds
            )
              events.push(DeliveryRetargeted.of(delivery, next, now));
            reopened.push(next);
            events.push(DeliveryReplayed.of(delivery, next, now, by));
            owed.push(next);
            result.push(next);
            continue;
          }
          switch (replay._tag) {
            case "Reopened": {
              const reopenedNow = owedNow(replay.delivery);
              reopened.push(reopenedNow);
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
        // reads above and this write, so nothing can come between them.
        if (events.length > 0) {
          yield* deliveries.replay({ reopened, created, events });
        }
        yield* announce(owed);
        return result;
      });

      const replay = Effect.fn("Replays.replay")(function* (
        id: DeliveryId,
        by?: string,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const found = yield* deliveries.findById(id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id });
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
      ) {
        // One more than a batch says whether another is left.
        const rows = yield* deliveries.list({
          limit: replayBatchSize + 1,
          before: query.before,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          direction: query.direction,
          destination: query.destination,
        });
        const batch = rows.slice(0, replayBatchSize);
        yield* reopen(batch, [], yield* DateTime.now, by);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.replay.count": batch.length,
        });
        const last = batch.at(-1);
        return {
          replayed: batch.map((delivery) => delivery.id),
          next: rows.length > replayBatchSize && last ? last.id : null,
        };
      });

      const replayRequest = Effect.fn("Replays.replayRequest")(function* (
        input: ReplayRequestInput,
        by?: string,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.request.id": input.id,
        });
        const request = yield* requests.findById(input.id);
        if (Option.isNone(request)) {
          return yield* new RequestNotFound({ id: input.id });
        }
        // Nothing is delivered round a failed check.
        if (request.value.held) {
          return yield* refuseReplay(input.id);
        }
        const now = yield* DateTime.now;
        const owned = yield* deliveries.ofRequest(input.id);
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
        const result = yield* reopen(existing, created, now, by, input.targets);
        // In the targets' order, whichever were replayed or created.
        return input.targets.flatMap((target) =>
          result.filter(
            (delivery) => delivery.destination === target.destination,
          ),
        );
      });

      return Replays.of({ replay, replayMatching, replayRequest });
    }),
  );
}
