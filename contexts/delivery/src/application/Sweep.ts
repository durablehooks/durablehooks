/**
 * The use case that calls again on the senders of deliveries nobody came
 * for, and keeps the environment's one wake-up on the next that will fall
 * due.
 *
 * Every pending delivery has a `dueAt`. When it passes and the delivery is
 * still pending, its message was lost, its dispatcher stopped, no machine
 * has taken it, or its wait for a retry is over: the sweep puts a
 * dispatcher's on the queue, nudges the machine listening for a machine's,
 * and gives up on a machine's that has waited `maxWaitForMachine`. A retry
 * is nothing more than a pending delivery that fell due. The host runs it
 * when a wake-up asked for through `Wakeup` arrives.
 *
 * A paused environment (`PauseRepository`) is swept of nothing: nothing is
 * queued, nobody is nudged, nothing is failed, and no wake-up is kept,
 * until `Pauses.resume` asks for one again.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Unreachable } from "../domain/Attempt.ts";
import { type Delivery, requeueAfter } from "../domain/Delivery.ts";
import {
  type DeliveryEvent,
  DeliveryOfferedToMachine,
  DeliveryRequeued,
  DeliveryWaitingForMachine,
} from "../domain/DeliveryEvent.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { IssueListener } from "./IssueListener.ts";
import { IssueRepository } from "./IssueRepository.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { queueDeliveries } from "./queueDeliveries.ts";
import { RetryPolicy } from "./RetryPolicy.ts";
import { settle } from "./settle.ts";
import { Wakeup } from "./Wakeup.ts";

/**
 * The most deliveries one sweep queues again. More than this due at once
 * are taken by the sweeps that follow immediately. It is also the most
 * messages a queue accepts in one batch.
 */
export const sweepBatchSize = 100;

/** What one sweep did. */
export class Swept extends Schema.Class<Swept>("@durablehooks/delivery/Swept")({
  /** The deliveries put on the queue again. */
  requeued: Schema.Array(DeliveryId),
  /** Deliveries for a machine, left to wait for one: nobody was listening. */
  waiting: Schema.Array(DeliveryId),
  /** Deliveries for a machine, which the machine listening was told of. */
  offered: Schema.Array(DeliveryId),
  /** Deliveries for a machine that none took in time, now failed. */
  givenUp: Schema.Array(DeliveryId),
  /** When the environment asked to be woken next, if anything is pending. */
  nextWakeAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** A change the sweep means to store, if nothing else changed it first. */
interface Change {
  readonly read: Delivery;
  readonly next: Delivery;
  readonly event: DeliveryEvent;
}

export class Sweep extends Context.Service<
  Sweep,
  {
    /**
     * Deals with every pending delivery that has fallen due, then asks to
     * be woken when the next one will.
     *
     * One the dispatcher sends is put on the queue again. If the queue
     * refuses, those are not changed and the sweep asks to be woken again
     * after `requeueAfter`. For those a machine sends, the machine
     * listening is nudged once, and each is looked at again later if one
     * was there, left until the end of its wait if not, and failed as
     * `Unreachable` once it has waited `maxWaitForMachine`.
     *
     * The queue and the nudge are calls outside the environment, and other
     * calls to it run while they are waited on: a claim or an attempt that
     * lands meanwhile is kept, and the sweep leaves that delivery alone.
     */
    readonly run: Effect.Effect<Swept, PersistenceError>;

    /**
     * Asks to be woken when the next pending delivery falls due. The host
     * calls this when it starts, so a wake-up that was lost is set again.
     * A paused environment asks for none.
     */
    readonly schedule: Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Sweep") {
  static readonly layer = Layer.effect(
    Sweep,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;
      const queue = yield* DispatchQueue;
      const listeners = yield* Listeners;
      const wakeup = yield* Wakeup;
      const pauses = yield* PauseRepository;
      const policy = yield* RetryPolicy;
      const issues = yield* IssueRepository;
      const listener = yield* IssueListener;
      const random = yield* SecureRandom.SecureRandom;

      /** Whether the environment is paused: then nothing is swept. */
      const paused = Effect.map(pauses.pausedSince, Option.isSome);

      /** Asks to be woken for the next due delivery, no earlier than `from`. */
      const wakeForNextDue = Effect.fnUntraced(function* (from: DateTime.Utc) {
        const next = yield* deliveries.nextDue;
        if (Option.isNone(next)) {
          return null;
        }
        const at = DateTime.max(next.value, from);
        yield* wakeup.noLaterThan(at);
        return at;
      });

      /**
       * Stores what can still be stored of these changes, and answers the
       * deliveries it was stored for.
       */
      const store = Effect.fnUntraced(function* (
        changes: ReadonlyArray<Change>,
      ) {
        if (changes.length === 0) {
          return new Set<DeliveryId>();
        }
        return new Set(
          yield* deliveries.saveIfUnchanged(
            changes.map(({ read, next, event }) => ({
              read,
              next,
              events: [event],
            })),
          ),
        );
      });

      /**
       * Fails a machine's delivery nobody took, as it stands now: the nudge
       * came between reading it and this, and a machine may have reported
       * on it since. Answers whether it was given up.
       */
      const giveUp = Effect.fnUntraced(function* (
        id: DeliveryId,
        now: DateTime.Utc,
        machineListening: boolean,
      ) {
        const found = yield* deliveries.findWithClaim(id);
        if (Option.isNone(found) || !found.value.delivery.isDue(now)) {
          return false;
        }
        const action = found.value.delivery.whenDue(now, machineListening);
        if (action._tag !== "GiveUp") {
          return false;
        }
        // Read again: the nudge was waited on, and a pause may have landed.
        const isPaused = yield* paused;
        const settled = yield* settle(
          {
            repository: deliveries,
            wakeup,
            waits: policy.waits,
            issues,
            listener,
            paused: isPaused,
          },
          found.value,
          {
            startedAt: now,
            durationMillis: 0,
            outcome: new Unreachable({ reason: action.reason }),
          },
        ).pipe(Effect.provideService(SecureRandom.SecureRandom, random));
        return Option.isSome(settled);
      });

      const run = Effect.gen(function* () {
        if (yield* paused) {
          // Nothing is queued, nobody is nudged, nothing is failed, and no
          // wake-up is kept: `Pauses.resume` asks for one again.
          yield* wakeup.cancel;
          return new Swept({
            requeued: [],
            waiting: [],
            offered: [],
            givenUp: [],
            nextWakeAt: null,
          });
        }
        const now = yield* DateTime.now;
        const found = yield* deliveries.due({ now, limit: sweepBatchSize });
        // The query finds them; the delivery's own rule decides.
        const due = found.filter((delivery) => delivery.isDue(now));
        yield* Effect.annotateCurrentSpan({
          "durablehooks.sweep.due": due.length,
        });

        // Once per sweep, however many are due: one nudge sets the machine
        // asking until it is told there is nothing. Whether it was there
        // decides what becomes of each of them, those at the end of their
        // wait included (it says why they failed).
        const machineListening = due.some((delivery) => !delivery.isDispatched)
          ? yield* listeners.nudge
          : false;

        // A dispatcher's delivery waiting for a retry has `dueAt` equal to
        // `readyAt`, and nothing moves `dueAt` earlier, so one that is due
        // is ready: queued now, it can be claimed when its message arrives.
        const toRequeue: Array<Delivery> = [];
        const waitingFor: Array<Change> = [];
        const offeredTo: Array<Change> = [];
        const toGiveUp: Array<DeliveryId> = [];
        for (const delivery of due) {
          const action = delivery.whenDue(now, machineListening);
          switch (action._tag) {
            case "Requeue":
              toRequeue.push(delivery);
              break;
            case "WaitForMachine":
              waitingFor.push({
                read: delivery,
                next: delivery.waitingForMachine(action.until),
                event: DeliveryWaitingForMachine.of(
                  delivery,
                  action.until,
                  now,
                ),
              });
              break;
            case "OfferedToMachine":
              offeredTo.push({
                read: delivery,
                next: delivery.waitingForMachine(action.until),
                event: DeliveryOfferedToMachine.of(delivery, action.until, now),
              });
              break;
            case "GiveUp":
              toGiveUp.push(delivery.id);
              break;
          }
        }

        // A machine's deliveries need nothing outside the environment, so
        // they are dealt with whether or not the queue is up.
        const stored = yield* store([...waitingFor, ...offeredTo]);
        const storedIds = (changes: ReadonlyArray<Change>) =>
          changes
            .map((change) => change.read.id)
            .filter((id) => stored.has(id));
        const waiting = storedIds(waitingFor);
        const offered = storedIds(offeredTo);
        const givenUp = yield* Effect.filter(toGiveUp, (id) =>
          giveUp(id, now, machineListening),
        );

        const queued = yield* queueDeliveries(
          queue,
          toRequeue,
          "sweep could not queue deliveries",
        );
        if (!queued) {
          // Still due, so asking for the next due time would wake at once
          // and spin against a queue that is down.
          const retryAt = DateTime.addDuration(now, requeueAfter);
          yield* wakeup.noLaterThan(retryAt);
          return new Swept({
            requeued: [],
            waiting,
            offered,
            givenUp,
            nextWakeAt: retryAt,
          });
        }

        // Queued first, then recorded: if recording fails they are queued
        // once more by the next sweep, and a second message does no harm.
        // One a dispatcher claimed or reported on while the queue was
        // waited on keeps that, and is not put back as it was read.
        yield* store(
          toRequeue.map((delivery) => {
            const next = delivery.requeued(now);
            return {
              read: delivery,
              next,
              event: DeliveryRequeued.of(next, now),
            };
          }),
        );

        return new Swept({
          requeued: toRequeue.map((delivery) => delivery.id),
          waiting,
          offered,
          givenUp,
          nextWakeAt: yield* wakeForNextDue(now),
        });
      }).pipe(Effect.withSpan("Sweep.run"));

      const schedule = Effect.gen(function* () {
        if (yield* paused) {
          return;
        }
        yield* wakeForNextDue(yield* DateTime.now);
      }).pipe(Effect.withSpan("Sweep.schedule"));

      return Sweep.of({ run, schedule });
    }),
  );
}
