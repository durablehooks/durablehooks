/**
 * The use cases that cancel deliveries by hand (docs/definition.md,
 * "Cancelling a delivery").
 *
 * Only a pending delivery nobody holds is cancelled. One a dispatcher or a
 * machine holds a claim on is left to the attempt under way, which settles
 * it; one already delivered, failed or cancelled stays as it is. A claim
 * that has lapsed holds nothing, so a delivery whose sender stopped
 * mid-send is cancelled, and the lapsed claim with it: an attempt its
 * sender reports late is then not listened to (`Deliveries.recordAttempt`
 * hears only a pending delivery claimed since its last attempt), and
 * neither settles it nor schedules a retry. The hand-out model checks this
 * (`formal/handout`, `NeverSentAfterCancel`, `LateAttemptIgnored`). That
 * holds until the delivery is replayed and handed out again: a report
 * names its delivery, not its hand-out, so one that comes after that is
 * taken as the new hand-out's (docs/definition.md, Known gaps).
 *
 * A cancelled delivery is settled, with no `dueAt`: the sweep never looks
 * at it, nobody claims or takes it, and no wake-up is asked for it. It
 * counts as neither delivered nor failed (no meter, no count: those count
 * attempts, and a cancel is none), opens no issue, counts in none and
 * resolves none. It can be replayed as any settled delivery can.
 *
 * It works while the environment is paused: a person cleaning up.
 *
 * `cancelAll` is the one way it is done, for one delivery or many, so
 * cancelling the deliveries of a destination removed from routing (decided,
 * not built) calls it with theirs.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import type { Delivery } from "../domain/Delivery.ts";
import { DeliveryCancelled } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { type DeliverySending, refuseSending } from "./DeliverySending.ts";
import { type DeliverySettled, refuseSettled } from "./DeliverySettled.ts";

/**
 * How many times `cancelAll` writes: a delivery that changed since it was
 * read is read again and tried again, this many times in all.
 */
const cancelTries = 3;

/** What `cancelAll` came to, delivery by delivery. */
export interface Cancelled {
  /** Those cancelled now, as they now are. */
  readonly cancelled: ReadonlyArray<Delivery>;
  /** Those left alone because someone holds them: as they are. */
  readonly sending: ReadonlyArray<Delivery>;
  /** Those left alone because they are settled already: as they are. */
  readonly settled: ReadonlyArray<Delivery>;
}

export class Cancels extends Context.Service<
  Cancels,
  {
    /**
     * Cancels one delivery by hand. Answers it as it now is, cancelled.
     * `DeliverySending` when someone holds it now, `DeliverySettled` when
     * it is delivered, failed or cancelled already: nothing changes. `by`
     * is who asked, kept on the event (`DeliveryCancelled`).
     */
    readonly cancel: (
      id: DeliveryId,
      by?: string,
    ) => Effect.Effect<
      Delivery,
      DeliveryNotFound | DeliverySending | DeliverySettled | PersistenceError
    >;

    /**
     * Cancels each of `deliveries`, as read, that may be, in one write
     * (and one more for any that changed meanwhile), and says what became
     * of each. One that changed since it was read is
     * read again and judged as it stands now: cancelled if nobody holds it
     * then, left if someone does or it is settled. `by` as for `cancel`.
     */
    readonly cancelAll: (
      deliveries: ReadonlyArray<Delivery>,
      by?: string,
    ) => Effect.Effect<Cancelled, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Cancels") {
  static readonly layer = Layer.effect(
    Cancels,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;

      const cancelAll = Effect.fn("Cancels.cancelAll")(function* (
        given: ReadonlyArray<Delivery>,
        by?: string,
      ) {
        const now = yield* DateTime.now;
        const cancelled: Array<Delivery> = [];
        const sending: Array<Delivery> = [];
        const settled: Array<Delivery> = [];
        let left = given;
        for (let tried = 0; tried < cancelTries && left.length > 0; tried++) {
          const changes: Array<{
            readonly read: Delivery;
            readonly next: Delivery;
            readonly events: ReadonlyArray<DeliveryCancelled>;
          }> = [];
          for (const delivery of left) {
            const cancel = delivery.cancel(now);
            switch (cancel._tag) {
              case "Cancelled":
                changes.push({
                  read: delivery,
                  next: cancel.delivery,
                  events: [DeliveryCancelled.of(delivery, now, by)],
                });
                break;
              case "Sending":
                sending.push(delivery);
                break;
              case "Settled":
                settled.push(delivery);
                break;
            }
          }
          // Only over each delivery as it was read: a claim or an attempt
          // that landed meanwhile is kept.
          const stored = new Set(
            changes.length === 0
              ? []
              : yield* deliveries.saveIfUnchanged(changes),
          );
          // One that changed is read again and judged as it stands now: an
          // attempt that left it waiting for a retry holds nothing, and it
          // is cancelled on the next try; a claim does, and it is left.
          const changed: Array<Delivery> = [];
          for (const change of changes) {
            if (stored.has(change.read.id)) {
              cancelled.push(change.next);
              continue;
            }
            const fresh = yield* deliveries.findById(change.read.id);
            if (Option.isSome(fresh)) {
              changed.push(fresh.value);
            }
          }
          left = changed;
        }
        // Changed under every try: something is at it, so it is left.
        for (const delivery of left) {
          (delivery.isPending ? sending : settled).push(delivery);
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.cancel.count": cancelled.length,
        });
        return { cancelled, sending, settled };
      });

      const cancel = Effect.fn("Cancels.cancel")(function* (
        id: DeliveryId,
        by?: string,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const found = yield* deliveries.findById(id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id });
        }
        const result = yield* cancelAll([found.value], by);
        const [done] = result.cancelled;
        if (done !== undefined) {
          return done;
        }
        const [left] = result.settled;
        if (left !== undefined) {
          return yield* refuseSettled(id, left.status);
        }
        return yield* refuseSending(id);
      });

      return Cancels.of({ cancel, cancelAll });
    }),
  );
}
