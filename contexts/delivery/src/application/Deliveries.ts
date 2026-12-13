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
 * `RetryPolicy`, as many as its destination's `retries` in routing says
 * then, each lengthened by the answer's `Retry-After`: `recordAttempt`
 * leaves it pending, ready and due at the end of the wait, and asks to be
 * woken then. The sweep queues it like any other
 * pending delivery that fell due; nothing else about a retry is special.
 * One a machine sends is never retried.
 *
 * A delivery is handed out to go where its destination points then, which
 * `Destinations` says: a destination given a new URL or timeout in routing
 * reaches the deliveries still owed to it, and their next attempts record
 * the new URL. Reading deliveries back is `DeliveryReads`; replaying them
 * by hand is `Replays`.
 *
 * **Signed as it is handed out.** The job's headers are the forwarded ones
 * with what `DeliverySigning` answers set over them, made at the time of
 * the hand-out, so a retry and a replay carry a fresh time. Signing waits
 * on things outside the environment (a key, an HMAC, and the first time a
 * destination's secret is made), and other calls to the environment run
 * meanwhile: another hand-out of the same delivery, an attempt, a replay,
 * a pause. So a hand-out reads the delivery, signs, and only then claims
 * it, with a write that applies only over the delivery exactly as it read
 * it (`saveIfUnchanged`). Of two hand-outs of one delivery, one claims and
 * the other gets nothing. A delivery that cannot be signed is not claimed
 * at all: nothing is written, it stays pending and claimable at once, no
 * attempt is recorded and no retry used up, and the caller is told
 * (`SigningUnavailable`). The queue message is tried again, and the sweep
 * queues it, or tells the machine of it, when it falls due, as it does
 * any pending delivery.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import * as ClaimId from "../domain/ClaimId.ts";
import type { Delivery, DeliveryVia } from "../domain/Delivery.ts";
import { DeliveryRetargeted } from "../domain/DeliveryEvent.ts";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import { forwardedHeaders, ourHeaders } from "../domain/ForwardedHeaders.ts";
import * as SentHeaders from "../domain/SentHeaders.ts";
import { DeliveryNotFound } from "./DeliveryNotFound.ts";
import { DeliveryRepository, type WithClaim } from "./DeliveryRepository.ts";
import { DeliverySigning } from "./DeliverySigning.ts";
import { Destinations } from "./Destinations.ts";
import { DispatchJob } from "./DispatchJob.ts";
import { IssueListener } from "./IssueListener.ts";
import { IssueRepository } from "./IssueRepository.ts";
import { ListenerUpgradeRequired } from "./ListenerUpgradeRequired.ts";
import { PauseRepository } from "./PauseRepository.ts";
import type { RecordAttemptInput } from "./RecordAttemptInput.ts";
import { RequestRepository } from "./RequestRepository.ts";
import { RetryPolicy } from "./RetryPolicy.ts";
import { settle } from "./settle.ts";
import type { SigningUnavailable } from "./SigningUnavailable.ts";
import { Wakeup } from "./Wakeup.ts";

/** A duplicate is acknowledged again. A superseded sender must discard its result. */
export interface AttemptReport {
  readonly delivery: Delivery;
  readonly ignored: boolean;
}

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
     * keeps a retry from being sent early. `SigningUnavailable` when the
     * job could not be signed: nothing was claimed.
     */
    readonly claim: (
      id: DeliveryId,
    ) => Effect.Effect<
      Option.Option<DispatchJob>,
      SigningUnavailable | PersistenceError
    >;

    /**
     * For a machine that asks for work: claims the oldest delivery a
     * machine may take (`Delivery.isTakeable`), exactly as `claim` does for
     * a dispatcher, and returns its job. `None` when there is none. It does
     * not look at `dueAt`: a machine that connects is given whatever is
     * owed, at once, short of what has waited out `maxWaitForMachine`.
     * `None` too while the environment is paused. `SigningUnavailable`
     * when the job could not be signed: nothing was claimed, and the
     * delivery waits for the sweep to tell the machine of it again.
     */
    readonly take: Effect.Effect<
      Option.Option<DispatchJob>,
      SigningUnavailable | PersistenceError
    >;

    /** Recheck the listener after signing, before consuming any claim. */
    readonly takeForListener: <E>(
      claims: boolean,
      authorize: Effect.Effect<void, E>,
    ) => Effect.Effect<
      Option.Option<DispatchJob>,
      SigningUnavailable | PersistenceError | ListenerUpgradeRequired | E
    >;

    /** A legacy listener needs an upgrade and has no more active jobs to finish. */
    readonly legacyUpgradeReady: Effect.Effect<boolean, PersistenceError>;

    /**
     * Records an attempt and settles the delivery: delivered if the attempt
     * succeeded; if not, pending until its next attempt when the schedule
     * has one left for it, failed otherwise. `by` is who reports it, and
     * only the sender the delivery belongs to is listened to: an attempt
     * from the other, or for a delivery that is no longer pending, is
     * ignored, and the delivery is returned as it is. So is a report for a
     * delivery whose current claim differs from the one reported.
     */
    readonly recordAttempt: (
      input: RecordAttemptInput,
      by: DeliveryVia,
    ) => Effect.Effect<AttemptReport, DeliveryNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Deliveries") {
  static readonly layer = Layer.effect(
    Deliveries,
    Effect.gen(function* () {
      const deliveries = yield* DeliveryRepository;
      const requests = yield* RequestRepository;
      const destinations = yield* Destinations;
      const signing = yield* DeliverySigning;
      const wakeup = yield* Wakeup;
      const pauses = yield* PauseRepository;
      const policy = yield* RetryPolicy;
      const issues = yield* IssueRepository;
      const listener = yield* IssueListener;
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

      /** How many retries routing gives a destination now, if it says. */
      const retriesOf = (delivery: Delivery) =>
        destinations
          .find(delivery.destination, delivery.url)
          .pipe(
            Effect.map((found) =>
              Option.isSome(found) &&
              found.value.endpointGeneration === delivery.endpointGeneration
                ? found.value.retries
                : delivery.endpointRetryLimit,
            ),
          );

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
        const current = yield* destinations.find(
          delivery.destination,
          delivery.url,
        );
        if (
          Option.isNone(current) ||
          current.value.endpointGeneration !== delivery.endpointGeneration ||
          current.value.via !== delivery.via
        ) {
          return { delivery, events: [] };
        }
        if (
          current.value.url === delivery.url &&
          current.value.timeoutSeconds === delivery.timeoutSeconds
        ) {
          // A policy-only edit changes no address on the timeline.
          return {
            delivery:
              delivery.source?.startsWith("@") &&
              current.value.retries !== delivery.endpointRetryLimit
                ? delivery.retargeted(current.value)
                : delivery,
            events: [],
          };
        }
        const retargeted = delivery.retargeted(current.value);
        return {
          delivery: retargeted,
          events: [DeliveryRetargeted.of(delivery, retargeted, now)],
        };
      });

      const nextClaim = ClaimId.generate.pipe(
        Effect.provideService(SecureRandom.SecureRandom, random),
      );

      /**
       * Signs, then claims, a delivery its sender may take now, and builds
       * the job: the one way a delivery is handed out, by `claim` and `take`
       * alike. `found` is the delivery as the caller read it at `now`, and
       * found it claimable. `None` when, by the time it is signed, it is no
       * longer as it was read (another hand-out claimed it, an attempt or a
       * replay landed) or the environment was paused meanwhile.
       */
      const handOut = Effect.fnUntraced(function* <E>(
        { delivery: found, lastClaim }: WithClaim,
        now: DateTime.Utc,
        claimId: ClaimId.ClaimId | null,
        authorize: Effect.Effect<void, E>,
      ) {
        const request = yield* requests.findById(found.requestId);
        if (Option.isNone(request)) {
          return Option.none<DispatchJob>();
        }
        // Waited on: other calls to the environment may run meanwhile. A
        // failure leaves the delivery exactly as it was, unclaimed.
        const signed = yield* signing.headers({
          delivery: found,
          request: request.value,
          at: now,
        });
        // A refused handoff must never consume a lease or the one legacy
        // handout. Recheck mutable local state after the remote call.
        yield* authorize;
        if (yield* paused) {
          return Option.none<DispatchJob>();
        }
        // The claim holds from when it is written, not from when the
        // delivery was read: signing may take a while.
        const claimedAt = yield* DateTime.now;
        // And it must still be its sender's to take then: a machine's
        // delivery whose hour ended while it was signed is not handed out.
        if (
          found.isDispatched
            ? !found.isClaimable(claimedAt)
            : !found.isTakeable(claimedAt)
        ) {
          return Option.none<DispatchJob>();
        }
        const { delivery, events } = yield* retarget(found, claimedAt);
        // The claim, and the new destination if any, are stored only over
        // the delivery as it was read before signing, so of two hand-outs
        // that signed it at once, one claims it and the other gets nothing.
        const ids = {
          requestId: request.value.id,
          deliveryId: delivery.id,
          // The number `settle` gives the attempt this job comes to.
          attempt: delivery.attemptCount + 1,
          test: request.value.test,
        };
        // What was sent, as a person is shown it, kept with the claim for
        // the attempt it comes to.
        const sent = SentHeaders.of({
          received: request.value.headers,
          ours: ourHeaders(ids),
          signed: signed.added,
        });
        const claimed = yield* deliveries.saveIfUnchanged([
          {
            read: found,
            next: delivery.claimed(claimedAt),
            events,
            handedOut: { headers: sent, claimId, previous: lastClaim },
          },
        ]);
        if (claimed.length === 0) {
          return Option.none<DispatchJob>();
        }
        return Option.some(
          new DispatchJob({
            ...(claimId === null ? {} : { claimId }),
            deliveryId: delivery.id,
            queuedVersion: delivery.queuedVersion,
            queuedSubscribers: delivery.queuedSubscribers,
            requestId: request.value.id,
            url: delivery.url,
            timeoutSeconds: delivery.timeoutSeconds,
            method: request.value.method,
            headers: {
              ...forwardedHeaders(request.value.headers, ids),
              ...signed.headers,
            },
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
        const found = yield* deliveries.findWithClaim(id);
        // A machine's delivery is never the dispatcher's to send, so a
        // stray queue message cannot send it from the cloud.
        if (
          Option.isNone(found) ||
          !found.value.delivery.isDispatched ||
          !found.value.delivery.isClaimable(now)
        ) {
          return Option.none<DispatchJob>();
        }
        return yield* handOut(found.value, now, yield* nextClaim, Effect.void);
      });

      /**
       * How many times `take` reads the oldest again after losing it to
       * another hand-out while it was being signed: a machine that asked
       * while there is work is not told there is none.
       */
      const takeTries = 3;

      const takeFor = <E, A>(
        identify: (row: WithClaim) => Effect.Effect<ClaimId.ClaimId | null, E>,
        authorize: Effect.Effect<void, A>,
      ) =>
        Effect.gen(function* () {
          for (let tried = 0; tried < takeTries; tried++) {
            if (yield* paused) {
              return Option.none<DispatchJob>();
            }
            const now = yield* DateTime.now;
            const found = yield* deliveries.oldestForMachine(now);
            // The query finds it; the delivery's own rule decides. The two say
            // the same, and should they ever not, nothing is handed out that
            // the rule forbids.
            if (Option.isNone(found) || !found.value.delivery.isTakeable(now)) {
              return Option.none<DispatchJob>();
            }
            yield* Effect.annotateCurrentSpan({
              "durablehooks.delivery.id": found.value.delivery.id,
            });
            const job = yield* handOut(
              found.value,
              now,
              yield* identify(found.value),
              authorize,
            );
            if (Option.isSome(job)) {
              return job;
            }
          }
          return Option.none<DispatchJob>();
        }).pipe(Effect.withSpan("Deliveries.take"));

      const take = takeFor(() => nextClaim, Effect.void);
      // A legacy Outcome names only the delivery. Never grant a second
      // such hand-out, even after cancellation, replay or a cold start.
      const legacy = ({ lastClaim }: WithClaim) =>
        lastClaim === "fresh"
          ? Effect.succeed(null)
          : Effect.fail(new ListenerUpgradeRequired({}));

      // Older listeners pipeline Takes. Closing on the first refusal would
      // interrupt unrelated HTTP requests. Leases survive a reconnect or
      // object eviction, but an abandoned job cannot block an upgrade forever.
      const legacyUpgradeReady = Effect.gen(function* () {
        if (yield* paused) return false;
        const now = yield* DateTime.now;
        const next = yield* deliveries.oldestForMachine(now);
        return (
          Option.isSome(next) &&
          next.value.lastClaim !== "fresh" &&
          next.value.delivery.isTakeable(now) &&
          !(yield* deliveries.hasLegacyInFlight(now))
        );
      }).pipe(Effect.withSpan("Deliveries.legacyUpgradeReady"));

      const recordAttempt = Effect.fn("Deliveries.recordAttempt")(function* (
        input: RecordAttemptInput,
        by: DeliveryVia,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.id": input.deliveryId,
          "durablehooks.attempt.by": by,
        });
        const found = yield* deliveries.findWithClaim(input.deliveryId);
        if (Option.isNone(found)) {
          return yield* new DeliveryNotFound({ id: input.deliveryId });
        }
        const { delivery, lastClaim } = found.value;
        // A lapsed lease still accepts its own report until replaced. No
        // timestamp or attempt number can distinguish two such hand-outs.
        if (delivery.via !== by || lastClaim !== (input.claimId ?? null)) {
          return { delivery, ignored: true };
        }
        if (!delivery.isPending || delivery.claimedUntil === null) {
          // A listener resends on reconnect if it missed the acknowledgement.
          return {
            delivery,
            ignored: delivery.isPending || delivery.status === "cancelled",
          };
        }

        // An attempt under way when the environment was paused is still
        // recorded, and counted in its destination's issues, but opens
        // none: nothing is sent while it is paused.
        const isPaused = yield* paused;
        const settled = yield* settle(
          {
            repository: deliveries,
            wakeup: isPaused ? asleep : wakeup,
            waits: policy.waits,
            retriesOf,
            issues,
            listener,
            paused: isPaused,
          },
          found.value,
          input,
        ).pipe(Effect.provideService(SecureRandom.SecureRandom, random));
        if (Option.isNone(settled)) {
          const current = yield* deliveries.findById(input.deliveryId);
          if (Option.isNone(current))
            return yield* new DeliveryNotFound({ id: input.deliveryId });
          return { delivery: current.value, ignored: true };
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.delivery.status": settled.value.status,
        });
        return { delivery: settled.value, ignored: false };
      });

      return Deliveries.of({
        claim,
        take,
        takeForListener: (claims, authorize) =>
          takeFor(claims ? () => nextClaim : legacy, authorize),
        legacyUpgradeReady,
        recordAttempt,
      });
    }),
  );
}
