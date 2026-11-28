/**
 * The use cases that hand a delivery to its sender and settle it with what
 * the sender reports.
 *
 * Sending is not here. Whatever sends a delivery lives outside the
 * environment, asks for the job, and reports with `recordAttempt`. A
 * delivery is sent by the dispatcher Worker, which is told of it by the
 * queue and asks with `claim`; or, when its destination says
 * `via: "listen"`, by a machine running `dh listen`, which is nudged
 * through `Listeners` and asks with `take`. The two never send each other's.
 *
 * A paused environment (`PauseRepository`) hands nothing out: `claim` and
 * `take` answer as they do when there is nothing to send, and an attempt
 * recorded while paused asks to be woken for nothing, until
 * `Pauses.resume` sets the wake-up again. An attempt already under way is
 * still recorded.
 *
 * A delivery is sent at least once, not exactly once. A message can be lost
 * between the environment and a dispatcher, and a dispatcher can stop after
 * sending and before reporting. Both leave the delivery pending, and the
 * sweep (`Sweep`) calls on its sender again once it falls due.
 *
 * A failed attempt at one the dispatcher sends is retried on the waits of
 * `RetryPolicy`: `recordAttempt` leaves it pending, ready and due at the end
 * of the wait, and asks to be woken then. The sweep queues it like any other
 * pending delivery that fell due; nothing else about a retry is special.
 * One a machine sends is never retried.
 *
 * A delivery is handed out to go where its destination points then, which
 * `Destinations` says: a destination given a new URL or timeout in routing
 * reaches the deliveries still owed to it, and their next attempts record
 * the new URL. Reading deliveries back is `DeliveryReads`; replaying them
 * by hand is `Replays`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Delivery, DeliveryVia } from "../domain/Delivery.ts";
import { DeliveryRetargeted } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import { forwardedHeaders } from "../domain/ForwardedHeaders.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { Destinations } from "./Destinations.ts";
import { DispatchJob } from "./DispatchJob.ts";
import { PauseRepository } from "./PauseRepository.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { RetryPolicy } from "./RetryPolicy.ts";
import { settle } from "./settle.ts";
import { Wakeup } from "./Wakeup.ts";

export class Deliveries extends Context.Service<
  Deliveries,
  {
    /**
     * The job for a delivery that is pending, ready, and that no other
     * dispatcher holds, or `None` when there is nothing to send: the
     * delivery is done, is waiting for a retry, is being sent by someone
     * else, is a machine's to send, or does not exist, or the environment
     * is paused. The caller has the
     * delivery to itself for `claimLease`. A dispatcher that gets `None` has
     * nothing to do, which makes a message delivered twice harmless, and
     * keeps a retry from being sent early.
     */
    readonly claim: (
      id: DeliveryId,
    ) => Effect.Effect<Option.Option<DispatchJob>, PersistenceError>;

    /**
     * For a machine that asks for work: claims the oldest delivery a
     * machine may take (`Delivery.isTakeable`), exactly as `claim` does for
     * a dispatcher, and returns its job. `None` when there is none. It does
     * not look at `dueAt`: a machine that connects is given whatever is
     * owed, at once, short of what has waited out `maxWaitForMachine`.
     * `None` too while the environment is paused.
     */
    readonly take: Effect.Effect<Option.Option<DispatchJob>, PersistenceError>;

    /**
     * Records an attempt and settles the delivery: delivered if the attempt
     * succeeded; if not, pending until its next attempt when the schedule
     * has one left for it, failed otherwise. `by` is who reports it, and
     * only the sender the delivery belongs to is listened to: an attempt
     * from the other, or for a delivery that is no longer pending, is
     * ignored, and the delivery is returned as it is. So is a report for a
     * delivery nobody has claimed since its last attempt or its replay: a
     * late copy of a report already recorded.
     */
    readonly recordAttempt: (
      input: RecordAttemptInput,
      by: DeliveryVia,
    ) => Effect.Effect<Delivery, DeliveryNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Deliveries") {
  static readonly layer = Layer.effect(
    Deliveries,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;
      const requests = yield* RequestRepository;
      const destinations = yield* Destinations;
      const wakeup = yield* Wakeup;
      const pauses = yield* PauseRepository;
      const policy = yield* RetryPolicy;
      const random = yield* SecureRandom.SecureRandom;

      /** Whether the environment is paused: then nothing is handed out. */
      const paused = Effect.map(pauses.pausedSince, Option.isSome);

      /**
       * The wake-up an attempt recorded while paused asks for: none.
       * `Pauses.resume` asks for the next due delivery, its retry among
       * them.
       */
      const asleep = Wakeup.of({
        noLaterThan: () => Effect.void,
        cancel: Effect.void,
      });

      /**
       * The delivery as it is to be sent now: bound where its destination
       * points in routing, if that has changed, with the event that says
       * so. Left as it is if routing no longer has the destination, or has
       * it sent by someone else: who sends a delivery never changes, and
       * routing changed afterwards affects new webhooks only.
       */
      const retarget = Effect.fnUntraced(function* (
        delivery: Delivery,
        now: DateTime.Utc,
      ) {
        const current = yield* destinations.find(delivery.destination);
        if (
          Option.isNone(current) ||
          current.value.via !== delivery.via ||
          (current.value.url === delivery.url &&
            current.value.timeoutSeconds === delivery.timeoutSeconds)
        ) {
          return { delivery, events: [] };
        }
        const retargeted = delivery.retargeted(current.value);
        return {
          delivery: retargeted,
          events: [DeliveryRetargeted.of(delivery, retargeted, now)],
        };
      });

      /**
       * Claims a delivery its sender may take now, and builds the job: the
       * one way a delivery is handed out, by `claim` and `take` alike.
       */
      const handOut = Effect.fnUntraced(function* (
        found: Delivery,
        now: DateTime.Utc,
      ) {
        const request = yield* requests.findById(found.requestId);
        if (Option.isNone(request)) {
          return Option.none<DispatchJob>();
        }
        const { delivery, events } = yield* retarget(found, now);
        // Nothing waits on anything outside the environment between the
        // caller's check and this write, so no other claim can come between.
        // The new destination, if any, is stored in the same write.
        yield* deliveries.save([delivery.claimed(now)], events);
        return Option.some(
          new DispatchJob({
            deliveryId: delivery.id,
            requestId: request.value.id,
            url: delivery.url,
            timeoutSeconds: delivery.timeoutSeconds,
            method: request.value.method,
            headers: forwardedHeaders(request.value.headers, {
              requestId: request.value.id,
              deliveryId: delivery.id,
              // The number `settle` gives the attempt this job comes to.
              attempt: delivery.attemptCount + 1,
            }),
            body: request.value.body,
          }),
        );
      });

      const claim = Effect.fn("Deliveries.claim")(function* (id: DeliveryId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        if (yield* paused) {
          return Option.none<DispatchJob>();
        }
        const now = yield* DateTime.now;
        const found = yield* deliveries.findById(id);
        // A machine's delivery is never the dispatcher's to send, so a
        // stray queue message cannot send it from the cloud.
        if (
          Option.isNone(found) ||
          !found.value.isDispatched ||
          !found.value.isClaimable(now)
        ) {
          return Option.none<DispatchJob>();
        }
        return yield* handOut(found.value, now);
      });

      const take = Effect.gen(function* () {
        if (yield* paused) {
          return Option.none<DispatchJob>();
        }
        const now = yield* DateTime.now;
        const found = yield* deliveries.oldestForMachine(now);
        // The query finds it; the delivery's own rule decides. The two say
        // the same, and should they ever not, nothing is handed out that
        // the rule forbids.
        if (Option.isNone(found) || !found.value.isTakeable(now)) {
          return Option.none<DispatchJob>();
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": found.value.id,
        });
        return yield* handOut(found.value, now);
      }).pipe(Effect.withSpan("Deliveries.take"));

      const recordAttempt = Effect.fn("Deliveries.recordAttempt")(function* (
        input: RecordAttemptInput,
        by: DeliveryVia,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": input.deliveryId,
          "durablehooks.attempt.by": by,
        });
        const found = yield* deliveries.findById(input.deliveryId);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id: input.deliveryId });
        }
        const delivery = found.value;
        // The sender that never had the delivery cannot have sent it: such a
        // report is a bug or a forgery, and changes nothing.
        if (!delivery.isPending || delivery.via !== by) {
          return delivery;
        }
        // A sender reports only what it claimed, and an attempt or a replay
        // ends the claim. Between attempts a delivery is pending and
        // unclaimed, so a late copy of a report already recorded would
        // otherwise count as another attempt. A machine's delivery is
        // pending after its attempt only once it is replayed, and the same
        // holds for it then. A claim that has lapsed is not ended: a
        // machine may report after reconnecting, when it has (docs/relay.md).
        if (delivery.claimedUntil === null) {
          return delivery;
        }

        const settled = yield* settle(
          {
            repository: deliveries,
            wakeup: (yield* paused) ? asleep : wakeup,
            waits: policy.waits,
          },
          delivery,
          input,
        ).pipe(Effect.provideService(SecureRandom.SecureRandom, random));
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": settled.status,
        });
        return settled;
      });

      return Deliveries.of({ claim, take, recordAttempt });
    }),
  );
}
