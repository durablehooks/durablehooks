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
 * the new URL.
 *
 * "Retry" is automatic; "replay" is by hand. A replay (`replay`,
 * `replayMatching`, `replayRequest`) reopens deliveries: each is another
 * attempt at the same delivery, never a copy of it. A request replayed is
 * given a delivery to each destination routing sends its source to now that
 * it has none for, and its deliveries to destinations it no longer goes to
 * are left alone. Replaying a request lives here rather than in `Requests`
 * because all but the creating is reopening deliveries, which is this
 * service's to do.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Random,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Attempt, AttemptOutcome, Unreachable } from "../domain/Attempt.ts";
import * as AttemptId from "../domain/AttemptId.ts";
import {
  Delivery,
  DeliveryStatus,
  DeliveryTarget,
  type DeliveryVia,
  requeueAfter,
  TimeoutSeconds,
} from "../domain/Delivery.ts";
import {
  AttemptRecorded,
  DeliveryCreated,
  type DeliveryEvent,
  DeliveryOfferedToMachine,
  DeliveryReplayed,
  DeliveryRequeued,
  DeliveryRetargeted,
  DeliveryWaitingForMachine,
} from "../domain/DeliveryEvent.ts";
import {
  DeliveryId,
  floor as firstDeliveryIdAt,
  generate as generateDeliveryId,
} from "../domain/DeliveryId.ts";
import { forwardedHeaders } from "../domain/ForwardedHeaders.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import { Headers } from "../domain/ReceivedRequest.ts";
import { RequestId } from "../domain/RequestId.ts";
import * as Announce from "./Announce.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { Destinations } from "./Destinations.ts";
import { DispatchQueue } from "./DispatchQueue.ts";
import { Listeners } from "./Listeners.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { RequestNotFound } from "./Requests.ts";
import { RetryPolicy } from "./RetryPolicy.ts";
import { Wakeup } from "./Wakeup.ts";

/** Everything needed to send one delivery: the HTTP request to make. */
export class DispatchJob extends Schema.Class<DispatchJob>(
  "@durablehooks/delivery/DispatchJob",
)({
  deliveryId: DeliveryId,
  requestId: RequestId,
  /** Where to send it: its destination's URL as routing has it now. */
  url: Schema.NonEmptyString,
  /** How long the destination has to answer, as routing has it now. */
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

/**
 * The most deliveries `count` counts. Past it the answer says only that
 * there are more: every read in an environment is bounded, a count too.
 */
export const countCap = 100;

/** Which deliveries `count` counts: the narrowing `list` takes. */
export const CountDeliveriesQuery = Schema.Struct({
  /** Only deliveries in this state now. */
  status: DeliveryStatus,
  /** Only deliveries to this destination. */
  destination: Schema.optional(Schema.String),
  /** Only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
});
export type CountDeliveriesQuery = typeof CountDeliveriesQuery.Type;

/**
 * How many deliveries are in a state now, up to `countCap`: "37", or with
 * `more`, "100+". Whatever settled them and however often, it is what they
 * are now, so a failed delivery replayed and delivered is not counted as
 * failed.
 */
export const DeliveryCount = Schema.Struct({
  /** How many, never more than `countCap`. */
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: countCap })),
  /** Whether there are more than `count`: only ever with `count` at the cap. */
  more: Schema.Boolean,
});
export type DeliveryCount = typeof DeliveryCount.Type;

/** A delivery with every attempt made at it, first to last. */
export class DeliveryDetail extends Schema.Class<DeliveryDetail>(
  "@durablehooks/delivery/DeliveryDetail",
)({
  delivery: Delivery,
  attempts: Schema.Array(Attempt),
}) {}

/**
 * The most deliveries one bulk replay reopens. More are reopened by the
 * calls that follow, each given the last one's `next`. It is also the most
 * messages a queue accepts in one batch.
 */
export const replayBatchSize = 100;

/**
 * Which deliveries a bulk replay reopens. Only failed ones, for now: the
 * status is named, so another may be allowed later without changing what a
 * client that names `failed` is given.
 */
export const ReplayDeliveriesQuery = Schema.Struct({
  status: Schema.Literal("failed"),
  /** Only deliveries to this destination. */
  destination: Schema.optional(Schema.String),
  /** Only deliveries created at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
  /** Only deliveries older than this one: the `next` of the call before. */
  before: Schema.optional(DeliveryId),
});
export type ReplayDeliveriesQuery = typeof ReplayDeliveriesQuery.Type;

/** What one call of a bulk replay reopened. */
export const ReplayedBatch = Schema.Struct({
  /** The deliveries reopened, newest first. */
  replayed: Schema.Array(DeliveryId),
  /**
   * Pass as `before` for the next batch. `null` when no delivery the query
   * names is left. A delivery reopened leaves the failed set, so the next
   * batch is found by identifier, not by counting.
   */
  next: Schema.NullOr(DeliveryId),
});
export type ReplayedBatch = typeof ReplayedBatch.Type;

/** A request to replay, with where routing sends its source now. */
export const ReplayRequestInput = Schema.Struct({
  id: RequestId,
  /**
   * The destinations to replay it to, as routing has them now: the
   * caller's reading, as `Requests.receive` is given its targets.
   */
  targets: Schema.Array(DeliveryTarget),
});
export type ReplayRequestInput = typeof ReplayRequestInput.Type;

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

    /**
     * How many deliveries the query names are in its state now, counted
     * up to `countCap`.
     */
    readonly count: (
      query: CountDeliveriesQuery,
    ) => Effect.Effect<DeliveryCount, PersistenceError>;

    /** One delivery with its attempts. */
    readonly get: (
      id: DeliveryId,
    ) => Effect.Effect<DeliveryDetail, DeliveryNotFound | PersistenceError>;

    /**
     * Every delivery a request was given, each with its attempts, in the
     * order they were created. Empty for a request routing sent nowhere
     * that no replay has since given one, and for one that does not exist.
     */
    readonly ofRequest: (
      id: RequestId,
    ) => Effect.Effect<ReadonlyArray<DeliveryDetail>, PersistenceError>;

    /**
     * Replays a delivery by hand, whatever its status: one that failed, one
     * that was delivered, or one waiting for a retry, which is brought
     * forward. It is pending again, ready now, at the start of its retry
     * schedule, and its sender is told as a new delivery's is. One being
     * sent right now is left as it is, and one already pending and ready
     * is only told of again. Returns the delivery as it now is.
     */
    readonly replay: (
      id: DeliveryId,
    ) => Effect.Effect<Delivery, DeliveryNotFound | PersistenceError>;

    /**
     * Replays, as `replay` does, the failed deliveries the query names,
     * newest first, at most `replayBatchSize` of them, in one write. The
     * rest are reached by calling again with `before` set to `next`.
     */
    readonly replayMatching: (
      query: ReplayDeliveriesQuery,
    ) => Effect.Effect<ReplayedBatch, PersistenceError>;

    /**
     * Replays a request to each of `targets`: a delivery it already has to
     * that destination is replayed as `replay` does, and one it has none
     * for is created, now, and counted on the request. Its deliveries to
     * destinations not among the targets are left alone. Returns the
     * deliveries for the targets, as they now are, in the targets' order.
     */
    readonly replayRequest: (
      input: ReplayRequestInput,
    ) => Effect.Effect<
      ReadonlyArray<Delivery>,
      RequestNotFound | PersistenceError
    >;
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
      const destinations = yield* Destinations;
      const announce = yield* Announce.make;
      const random = yield* SecureRandom.SecureRandom;
      const policy = yield* RetryPolicy;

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
       * Records an attempt and settles the delivery with it, or schedules
       * its retry. The one path every attempt takes, so whatever counts
       * attempts and settled deliveries sees each the same way.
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
          url: delivery.url,
          startedAt: input.startedAt,
          durationMillis: input.durationMillis,
          outcome: input.outcome,
        });
        const now = yield* DateTime.now;
        // `Random` is the fiber's, so a test can fix the jitter.
        const draw = yield* Random.next;
        const settled = delivery.afterAttempt(attempt, now, {
          waits: policy.waits,
          draw,
        });
        yield* deliveries.recordAttempt(settled, attempt, now, [
          AttemptRecorded.of(settled, attempt, now),
        ]);
        // Its retry is due at `readyAt`, which is its `dueAt`: the sweep
        // then queues it, as it does any pending delivery that fell due.
        // An attempt recorded while paused asks for no wake-up: `resume`
        // asks for the next due one, this retry among them.
        if (settled.isPending && !(yield* paused)) {
          yield* wakeup.noLaterThan(settled.readyAt);
        }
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

        // A dispatcher's delivery waiting for a retry has `dueAt` equal to
        // `readyAt`, and nothing moves `dueAt` earlier, so one that is due
        // is ready: queued now, it can be claimed when its message arrives.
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

      const count = Effect.fn("Deliveries.count")(function* (
        query: CountDeliveriesQuery,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": query.status,
        });
        // One more than the cap says whether there are more.
        const counted = yield* deliveries.count({
          limit: countCap + 1,
          // Identifiers sort by time, so "since" is a bound on them.
          notBefore: query.since ? firstDeliveryIdAt(query.since) : undefined,
          status: query.status,
          destination: query.destination,
        });
        return {
          count: Math.min(counted, countCap),
          more: counted > countCap,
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

      /**
       * Replays deliveries, and stores with them those created for a
       * request that had none to a destination, then tells their senders.
       * The one way a replay is done, for one delivery, many, or a request.
       * Returns each delivery as it now is, in the order given, the created
       * ones last.
       */
      const reopen = Effect.fnUntraced(function* (
        existing: ReadonlyArray<Delivery>,
        given: ReadonlyArray<Delivery>,
        now: DateTime.Utc,
      ) {
        // A paused environment stores the replay and tells nobody
        // (`Announce`): what it reopens or creates is due at once, so that
        // the sweep `resume` wakes sends it on as soon as the pause ends.
        const untold = yield* paused;
        const owedNow = (delivery: Delivery) =>
          untold ? delivery.untold(now) : delivery;
        const created = given.map(owedNow);
        const reopened: Array<Delivery> = [];
        const events: Array<DeliveryEvent> = [];
        const owed: Array<Delivery> = [];
        const result: Array<Delivery> = [];
        for (const delivery of existing) {
          const replay = delivery.replay(now);
          switch (replay._tag) {
            case "Reopened": {
              const reopenedNow = owedNow(replay.delivery);
              reopened.push(reopenedNow);
              events.push(DeliveryReplayed.of(delivery, reopenedNow, now));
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
        if (events.length > 0) {
          yield* deliveries.replay({ reopened, created, events });
        }
        yield* announce(owed);
        return result;
      });

      const replay = Effect.fn("Deliveries.replay")(function* (id: DeliveryId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.delivery.id": id });
        const delivery = yield* find(id);
        const [replayed = delivery] = yield* reopen(
          [delivery],
          [],
          yield* DateTime.now,
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": replayed.status,
        });
        return replayed;
      });

      const replayMatching = Effect.fn("Deliveries.replayMatching")(function* (
        query: ReplayDeliveriesQuery,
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
        yield* reopen(batch, [], yield* DateTime.now);
        yield* Effect.annotateCurrentSpan({
          "durablehooks.replay.count": batch.length,
        });
        const last = batch.at(-1);
        return {
          replayed: batch.map((delivery) => delivery.id),
          next: rows.length > replayBatchSize && last ? last.id : null,
        };
      });

      const replayRequest = Effect.fn("Deliveries.replayRequest")(function* (
        input: ReplayRequestInput,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.request.id": input.id,
        });
        const request = yield* requests.findById(input.id);
        if (Option.isNone(request)) {
          return yield* new RequestNotFound({ id: input.id });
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
        const result = yield* reopen(existing, created, now);
        // In the targets' order, whichever were replayed or created.
        return input.targets.flatMap((target) =>
          result.filter(
            (delivery) => delivery.destination === target.destination,
          ),
        );
      });

      return Deliveries.of({
        replay,
        replayMatching,
        replayRequest,
        claim,
        take,
        recordAttempt,
        sweep,
        scheduleSweep,
        pause,
        resume,
        pausedSince: pauses.pausedSince,
        list,
        count,
        get,
        ofRequest,
      });
    }),
  );
}
