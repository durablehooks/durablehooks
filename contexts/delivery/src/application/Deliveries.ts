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
 * A delivery is sent at least once, not exactly once. A message can be lost
 * between the environment and a dispatcher, and a dispatcher can stop after
 * sending and before reporting. Both leave the delivery pending, and the
 * sweep (`Sweep`) calls on its sender again once it falls due. Reading
 * deliveries back is `DeliveryReads`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Delivery, DeliveryVia } from "../domain/Delivery.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import { forwardedHeaders } from "../domain/ForwardedHeaders.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { DispatchJob } from "./DispatchJob.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { settle } from "./settle.ts";

export class Deliveries extends Context.Service<
  Deliveries,
  {
    /**
     * The job for a delivery that is pending and that no other dispatcher
     * holds, or `None` when there is nothing to send: the delivery is done,
     * is being sent by someone else, is a machine's to send, or does not
     * exist. The caller has the
     * delivery to itself for `claimLease`. A dispatcher that gets `None` has
     * nothing to do, which makes a message delivered twice harmless.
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
     */
    readonly take: Effect.Effect<Option.Option<DispatchJob>, PersistenceError>;

    /**
     * Records an attempt and settles the delivery: delivered if the attempt
     * succeeded, failed if not. `by` is who reports it, and only the sender
     * the delivery belongs to is listened to: an attempt from the other, or
     * for a delivery that is no longer pending, is ignored, and the
     * delivery is returned as it is.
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
      const random = yield* SecureRandom.SecureRandom;

      /**
       * Claims a delivery its sender may take now, and builds the job: the
       * one way a delivery is handed out, by `claim` and `take` alike.
       */
      const handOut = Effect.fnUntraced(function* (
        delivery: Delivery,
        now: DateTime.Utc,
      ) {
        const request = yield* requests.findById(delivery.requestId);
        if (Option.isNone(request)) {
          return Option.none<DispatchJob>();
        }
        // Nothing waits on anything outside the environment between the
        // caller's check and this write, so no other claim can come between.
        yield* deliveries.save([delivery.claimed(now)], []);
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
            }),
            body: request.value.body,
          }),
        );
      });

      const claim = Effect.fn("Deliveries.claim")(function* (id: DeliveryId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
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

        const settled = yield* settle(deliveries, delivery, input).pipe(
          Effect.provideService(SecureRandom.SecureRandom, random),
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": settled.status,
        });
        return settled;
      });

      return Deliveries.of({ claim, take, recordAttempt });
    }),
  );
}
