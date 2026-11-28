/**
 * The use cases for deliveries: hand one to its sender, record what came of
 * the attempt, call again on the senders of the ones nobody came for, and
 * read them back.
 *
 * Sending is not here. Whatever sends a delivery lives outside the
 * environment, asks for the job, and reports with `recordAttempt`. A
 * delivery is sent by the dispatcher Worker, which is told of it by the
 * queue and asks with `claim`; or, when its destination says
 * `via: "listen"`, by a machine running `dh listen`, which is nudged
 * through `Listeners` and asks with `take`. The two never send each other's.
 *
 * A paused environment (`PauseRepository`) hands nothing out: `claim` and
 * `take` answer as they do when there is nothing to send, and the sweep
 * does nothing and asks to be woken for nothing, until `resume` sets the
 * wake-up again. What it holds can still be read, and an attempt already
 * under way is still recorded.
 *
 * A delivery is sent at least once, not exactly once. A message can be lost
 * between the environment and a dispatcher, and a dispatcher can stop after
 * sending and before reporting. Both leave the delivery pending, and `sweep`
 * queues a pending delivery again once it falls due.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Attempt, AttemptOutcome, Unreachable } from "../domain/Attempt.ts";
import * as AttemptId from "../domain/AttemptId.ts";
import {
  Delivery,
  DeliveryStatus,
  type DeliveryVia,
  requeueAfter,
  TimeoutSeconds,
} from "../domain/Delivery.ts";
import {
  AttemptRecorded,
  DeliveryOfferedToMachine,
  DeliveryRequeued,
  DeliveryWaitingForMachine,
} from "../domain/DeliveryEvent.ts";
import {
  DeliveryId,
  floor as firstDeliveryIdAt,
} from "../domain/DeliveryId.ts";
import { forwardedHeaders } from "../domain/ForwardedHeaders.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import { Headers } from "../domain/ReceivedRequest.ts";
import { RequestId } from "../domain/RequestId.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { Wakeup } from "./Wakeup.ts";

/** Everything needed to send one delivery: the HTTP request to make. */
export class DispatchJob extends Schema.Class<DispatchJob>(
  "@durablehooks/delivery/DispatchJob",
)({
  deliveryId: DeliveryId,
  requestId: RequestId,
  url: Schema.NonEmptyString,
  /** How long the destination has to answer: the delivery's own. */
  timeoutSeconds: TimeoutSeconds,
  method: HttpMethod,
  /** The headers to send, already filtered and with ours added. */
  headers: Headers,
  /** The body exactly as it was received. */
  body: Schema.Uint8Array,
}) {}

/** What a sender reports after trying to send a delivery. */
export const RecordAttemptInput = Schema.Struct({
  deliveryId: DeliveryId,
  startedAt: Schema.DateTimeUtc,
  durationMillis: Schema.Int,
  outcome: AttemptOutcome,
});
export type RecordAttemptInput = typeof RecordAttemptInput.Type;

/** The largest page `list` returns, whatever the caller asks for. */
export const maxPageSize = 100;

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

export const ListDeliveriesQuery = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
  ),
  /** Return only deliveries older than this one. */
  before: Schema.optional(DeliveryId),
  /** Return only deliveries in this state. */
  status: Schema.optional(DeliveryStatus),
  /** Return only deliveries to this destination. */
  destination: Schema.optional(Schema.String),
  /** Return only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
});
export type ListDeliveriesQuery = typeof ListDeliveriesQuery.Type;

export const DeliveryPage = Schema.Struct({
  items: Schema.Array(Delivery),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(DeliveryId),
});
export type DeliveryPage = typeof DeliveryPage.Type;

/** A delivery with every attempt made at it, first to last. */
export class DeliveryDetail extends Schema.Class<DeliveryDetail>(
  "@durablehooks/delivery/DeliveryDetail",
)({
  delivery: Delivery,
  attempts: Schema.Array(Attempt),
}) {}

export class DeliveryNotFound extends Schema.TaggedError<DeliveryNotFound>()(
  "DeliveryNotFound",
  {
    id: DeliveryId,
  },
) {}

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
     * For a machine that asks for work: claims the oldest pending delivery
     * that goes `via: "listen"` and that nobody holds, exactly as `claim`
     * does for a dispatcher, and returns its job. `None` when there is
     * none. It does not look at `dueAt`: a machine that connects is given
     * whatever is owed, at once.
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

    /**
     * Deals with every pending delivery that has fallen due, then asks to
     * be woken when the next one will. The host calls this when a wake-up
     * asked for through `Wakeup` arrives.
     *
     * One the dispatcher sends is put on the queue again. If the queue
     * refuses, those are not changed and the sweep asks to be woken again
     * after `requeueAfter`. For those a machine sends, the machine
     * listening is nudged once, and each is looked at again later if one
     * was there, left until the end of its wait if not, and failed as
     * `Unreachable` once it has waited `maxWaitForMachine`.
     */
    readonly sweep: Effect.Effect<Swept, PersistenceError>;

    /**
     * Asks to be woken when the next pending delivery falls due. The host
     * calls this when it starts, so a wake-up that was lost is set again.
     */
    readonly scheduleSweep: Effect.Effect<void, PersistenceError>;

    /**
     * Pauses the environment, unless it is paused already, and answers
     * since when it is paused. Whatever wake-up was set is taken back.
     */
    readonly pause: Effect.Effect<DateTime.Utc, PersistenceError>;

    /**
     * Ends a pause, and asks to be woken for whatever fell due during it,
     * so it goes out; the machine listening is nudged at once if a delivery
     * is waiting for one. Resuming an environment that is not paused only
     * does the same, which is harmless.
     */
    readonly resume: Effect.Effect<void, PersistenceError>;

    /** Since when the environment is paused, or `None`. */
    readonly pausedSince: Effect.Effect<
      Option.Option<DateTime.Utc>,
      PersistenceError
    >;

    /** One page of deliveries, newest first. */
    readonly list: (
      query: ListDeliveriesQuery,
    ) => Effect.Effect<DeliveryPage, PersistenceError>;

    /** One delivery with its attempts. */
    readonly get: (
      id: DeliveryId,
    ) => Effect.Effect<DeliveryDetail, DeliveryNotFound | PersistenceError>;

    /**
     * Every delivery a request was given, each with its attempts, in the
     * order they were created. Empty for a request routing sent nowhere,
     * and for one that does not exist.
     */
    readonly ofRequest: (
      id: RequestId,
    ) => Effect.Effect<ReadonlyArray<DeliveryDetail>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/Deliveries") {
  static readonly layer = Layer.effect(
    Deliveries,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;
      const requests = yield* RequestRepository;
      const queue = yield* DispatchQueue;
      const listeners = yield* Listeners;
      const wakeup = yield* Wakeup;
      const pauses = yield* PauseRepository;
      const random = yield* SecureRandom.SecureRandom;

      /** Whether the environment is paused: then nothing is handed out. */
      const paused = Effect.map(pauses.pausedSince, Option.isSome);

      const find = Effect.fnUntraced(function* (id: DeliveryId) {
        const found = yield* deliveries.findById(id);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id });
        }
        return found.value;
      });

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
        if (Option.isNone(found)) {
          return Option.none<DispatchJob>();
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": found.value.id,
        });
        return yield* handOut(found.value, now);
      }).pipe(Effect.withSpan("Deliveries.take"));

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
       * Records an attempt and settles the delivery with it. The one path
       * every attempt takes, so whatever counts attempts and settled
       * deliveries sees each the same way.
       */
      const settle = Effect.fnUntraced(function* (
        delivery: Delivery,
        input: Omit<RecordAttemptInput, "deliveryId">,
      ) {
        const previous = yield* deliveries.attemptsOf(delivery.id);
        const attempt = new Attempt({
          id: yield* AttemptId.generate.pipe(
            Effect.provideService(SecureRandom.SecureRandom, random),
          ),
          deliveryId: delivery.id,
          number: previous.length + 1,
          startedAt: input.startedAt,
          durationMillis: input.durationMillis,
          outcome: input.outcome,
        });
        const now = yield* DateTime.now;
        const settled = delivery.afterAttempt(attempt, now);
        yield* deliveries.recordAttempt(settled, attempt, [
          AttemptRecorded.of(settled, attempt, now),
        ]);
        return settled;
      });

      /** Puts deliveries on the queue again. False if the queue refused. */
      const requeue = Effect.fnUntraced(function* (
        due: ReadonlyArray<Delivery>,
        now: DateTime.Utc,
      ) {
        if (due.length === 0) {
          return true;
        }
        const queued = yield* queue
          .enqueue(
            due.map((delivery) => ({
              environmentId: delivery.environmentId,
              deliveryId: delivery.id,
            })),
          )
          .pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logError("sweep could not queue deliveries", error).pipe(
                Effect.as(false),
              ),
            ),
          );
        if (!queued) {
          return false;
        }
        // Queued first, then recorded: if recording fails they are queued
        // once more by the next sweep, and a second message does no harm.
        const requeued = due.map((delivery) => delivery.requeued(now));
        yield* deliveries.save(
          requeued,
          requeued.map((delivery) => DeliveryRequeued.of(delivery, now)),
        );
        return true;
      });

      const sweep = Effect.gen(function* () {
        if (yield* paused) {
          // Nothing is queued, nobody is nudged, nothing is failed, and no
          // wake-up is kept: `resume` asks for one again.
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
        const due = yield* deliveries.due({ now, limit: sweepBatchSize });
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

        const toRequeue: Array<Delivery> = [];
        const forMachine: Array<Delivery> = [];
        const machineEvents: Array<
          DeliveryWaitingForMachine | DeliveryOfferedToMachine
        > = [];
        const waiting: Array<DeliveryId> = [];
        const offered: Array<DeliveryId> = [];
        const givenUp: Array<{ delivery: Delivery; reason: string }> = [];
        for (const delivery of due) {
          const action = delivery.whenDue(now, machineListening);
          switch (action._tag) {
            case "Requeue":
              toRequeue.push(delivery);
              break;
            case "WaitForMachine":
              forMachine.push(delivery.waitingForMachine(action.until));
              machineEvents.push(
                DeliveryWaitingForMachine.of(delivery, action.until, now),
              );
              waiting.push(delivery.id);
              break;
            case "OfferedToMachine":
              forMachine.push(delivery.waitingForMachine(action.until));
              machineEvents.push(
                DeliveryOfferedToMachine.of(delivery, action.until, now),
              );
              offered.push(delivery.id);
              break;
            case "GiveUp":
              givenUp.push({ delivery, reason: action.reason });
              break;
          }
        }

        // A machine's deliveries need nothing outside the environment, so
        // they are dealt with whether or not the queue is up.
        if (forMachine.length > 0) {
          yield* deliveries.save(forMachine, machineEvents);
        }
        yield* Effect.forEach(
          givenUp,
          ({ delivery, reason }) =>
            settle(delivery, {
              startedAt: now,
              durationMillis: 0,
              outcome: new Unreachable({ reason }),
            }),
          { discard: true },
        );
        const givenUpIds = givenUp.map(({ delivery }) => delivery.id);

        const queued = yield* requeue(toRequeue, now);
        if (!queued) {
          // Still due, so asking for the next due time would wake at once
          // and spin against a queue that is down.
          const retryAt = DateTime.addDuration(now, requeueAfter);
          yield* wakeup.noLaterThan(retryAt);
          return new Swept({
            requeued: [],
            waiting,
            offered,
            givenUp: givenUpIds,
            nextWakeAt: retryAt,
          });
        }

        return new Swept({
          requeued: toRequeue.map((delivery) => delivery.id),
          waiting,
          offered,
          givenUp: givenUpIds,
          nextWakeAt: yield* wakeForNextDue(now),
        });
      }).pipe(Effect.withSpan("Deliveries.sweep"));

      const scheduleSweep = Effect.gen(function* () {
        if (yield* paused) {
          return;
        }
        yield* wakeForNextDue(yield* DateTime.now);
      }).pipe(Effect.withSpan("Deliveries.scheduleSweep"));

      const pause = Effect.gen(function* () {
        const since = yield* pauses.pause(yield* DateTime.now);
        yield* wakeup.cancel;
        return since;
      }).pipe(Effect.withSpan("Deliveries.pause"));

      const resume = Effect.gen(function* () {
        yield* pauses.resume;
        const now = yield* DateTime.now;
        // A machine that asked while paused was told there was nothing, and
        // waits to be nudged: tell it now, rather than when the sweep next
        // comes round to its deliveries.
        if (Option.isSome(yield* deliveries.oldestForMachine(now))) {
          yield* listeners.nudge;
        }
        // What fell due while paused is due now, so this wakes at once.
        yield* wakeForNextDue(now);
      }).pipe(Effect.withSpan("Deliveries.resume"));

      const recordAttempt = Effect.fn("Deliveries.recordAttempt")(function* (
        input: RecordAttemptInput,
        by: DeliveryVia,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": input.deliveryId,
          "durablehooks.attempt.by": by,
        });
        const delivery = yield* find(input.deliveryId);
        // The sender that never had the delivery cannot have sent it: such a
        // report is a bug or a forgery, and changes nothing.
        if (!delivery.isPending || delivery.via !== by) {
          return delivery;
        }

        const settled = yield* settle(delivery, input);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": settled.status,
        });
        return settled;
      });

      const list = Effect.fn("Deliveries.list")(function* (
        query: ListDeliveriesQuery,
      ) {
        // One more than asked for says whether another page exists.
        const rows = yield* deliveries.list({
          limit: query.limit + 1,
          before: query.before,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          destination: query.destination,
        });
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        return {
          items,
          next: rows.length > query.limit && last ? last.id : null,
        };
      });

      const get = Effect.fn("Deliveries.get")(function* (id: DeliveryId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const delivery = yield* find(id);
        const attempts = yield* deliveries.attemptsOf(id);
        return new DeliveryDetail({ delivery, attempts });
      });

      const ofRequest = Effect.fn("Deliveries.ofRequest")(function* (
        id: RequestId,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
        const owed = yield* deliveries.ofRequest(id);
        // One per destination the request was routed to: a handful.
        return yield* Effect.forEach(owed, (delivery) =>
          Effect.map(
            deliveries.attemptsOf(delivery.id),
            (attempts) => new DeliveryDetail({ delivery, attempts }),
          ),
        );
      });

      return Deliveries.of({
        claim,
        take,
        recordAttempt,
        sweep,
        scheduleSweep,
        pause,
        resume,
        pausedSince: pauses.pausedSince,
        list,
        get,
        ofRequest,
      });
    }),
  );
}
