/**
 * Checking held requests again (docs/signatures.md, "Checking again"): one
 * by its identifier, or the held requests a query names, a hundred a call.
 *
 * A held request failed its check under `enforce` and was given no
 * delivery. Once its source's secret is right it is checked again, and one
 * that passes is given its deliveries then, as a request replayed is given
 * one to a destination connected since: created now, and told to their
 * senders exactly as a replay's are (`Announce`), so a paused environment
 * stores them, tells nobody, and has them due at once, for the sweep that
 * `Pauses.resume` wakes.
 *
 * The check itself is not this context's: it does not know how a signature
 * is read, nor where a source goes. Its caller does both, as `receive`'s
 * caller does, and passes them in as a `Judge`: the verdict reached now,
 * with what the source says now, and where routing sends the source now.
 * The rules are here:
 *
 * - a request not held is left alone, and the answer says so (`notHeld`):
 *   asking is never an error;
 * - one that fails again stays held, with this check's verdict stored
 *   over the last (the reason may have changed);
 * - one that passes, or that nothing holds any more (its source no longer
 *   verifies, or now only reports), is released: its verdict stored, its
 *   deliveries created, in one write with `RequestCheckedAgain`
 *   (`CheckOutcome`);
 * - a delivery is one per request and destination, for good: the write
 *   applies only over a request still held (`RequestRepository.recheck`),
 *   so of two checks that pass at once one gives the deliveries and the
 *   other finds it no longer held. A delivery it somehow has already to a
 *   destination is never made again.
 *
 * The bulk form judges every request of its batch before it writes any,
 * so a secret that cannot be read fails the call with nothing changed.
 * So does a scope the person confirmed that no longer holds: with
 * `expect`, a request that would be released to any other destinations,
 * or reached another way, refuses the batch (`CheckAgainScopeChanged`),
 * since routing changed after they reviewed it. `through` and `origin`
 * narrow which held requests are taken, so a webhook held after the
 * review, or a test event left out of it, is never checked by it.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { outcomeOf } from "../domain/CheckOutcome.ts";
import { Delivery, type DeliveryTarget } from "../domain/Delivery.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  RequestCheckedAgain,
} from "../domain/DeliveryEvent.ts";
import { generate as generateDeliveryId } from "../domain/DeliveryId.ts";
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import type { RequestId } from "../domain/RequestId.ts";
import type { Verification } from "../domain/Verification.ts";
import * as Announce from "./Announce.ts";
import {
  type CheckAgainScopeChanged,
  scopeChanged,
} from "./CheckAgainScopeChanged.ts";
import {
  type CheckAgainQuery,
  type CheckedAgain,
  type CheckedAgainBatch,
  checkAgainBatchSize,
  type ExpectedTarget,
} from "./CheckedAgain.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import { RequestRepository } from "./RequestRepository.ts";

/** What the caller reached for a held request, with what holds now. */
export interface Judgement {
  /** The verdict now: `null` when its source no longer verifies. */
  readonly verification: Verification | null;
  /**
   * Where routing sends its source now, as `Requests.receive` is given
   * its targets. Read only if the request is released.
   */
  readonly targets: ReadonlyArray<DeliveryTarget>;
}

/**
 * The caller's check of a held request, with its secrets in force now and
 * the timestamp read against when the request arrived.
 */
export type Judge<E> = (
  request: ReceivedRequest,
) => Effect.Effect<Judgement, E>;

/**
 * Whether routing's targets are exactly the destinations confirmed, each
 * reached the way it was confirmed: none more, none fewer, none switched
 * between `dh listen` and its own URL.
 */
const sameTargets = (
  targets: ReadonlyArray<DeliveryTarget>,
  expected: ReadonlyArray<ExpectedTarget>,
): boolean => {
  const key = (target: { destination: string; via: string }) =>
    `${target.via}\u0000${target.destination}`;
  const want = new Set(expected.map(key));
  const got = new Set(targets.map(key));
  return want.size === got.size && [...got].every((each) => want.has(each));
};

export class Rechecks extends Context.Service<
  Rechecks,
  {
    /**
     * Checks one request again, if it is held. `by` is who asked, kept on
     * the check's event (`RequestCheckedAgain`).
     */
    readonly checkAgain: <E>(
      id: RequestId,
      judge: Judge<E>,
      by?: string,
    ) => Effect.Effect<CheckedAgain, RequestNotFound | PersistenceError | E>;

    /**
     * Checks again, as `checkAgain` does, the held requests the query
     * names, newest first, at most `checkAgainBatchSize` of them. The rest
     * are reached by calling again with `before` set to `next`.
     */
    readonly checkAgainMatching: <E>(
      query: CheckAgainQuery,
      judge: Judge<E>,
      by?: string,
    ) => Effect.Effect<
      CheckedAgainBatch,
      PersistenceError | CheckAgainScopeChanged | E
    >;
  }
>()("@durablehooks/delivery/application/Rechecks") {
  static readonly layer = Layer.effect(
    Rechecks,
    Effect.gen(function* () {
      const requests = yield* RequestRepository;
      const deliveries = yield* DeliveryRepository;
      const pauses = yield* PauseRepository;
      const announce = yield* Announce.make;
      const random = yield* SecureRandom.SecureRandom;

      /** A request left as it is, answered as it now stands. */
      const asItIs = (request: {
        readonly id: RequestId;
        readonly source: string | null;
        readonly verification: Verification | null;
        readonly test: boolean;
      }): CheckedAgain => ({
        requestId: request.id,
        source: request.source,
        outcome: "notHeld",
        verification: request.verification,
        deliveries: [],
        test: request.test,
      });

      /**
       * Stores what a held request's check reached, and answers it with
       * the deliveries now owed, for the caller to tell their senders.
       */
      const settle = Effect.fnUntraced(function* (
        request: ReceivedRequestSummary,
        judgement: Judgement,
        now: DateTime.Utc,
        untold: boolean,
        by: string | undefined,
        routingVersion?: number,
      ) {
        const { verification } = judgement;
        const outcome = outcomeOf(verification);
        const created: Array<Delivery> = [];
        if (outcome !== "held") {
          const owned = yield* deliveries.ofRequest(request.id);
          for (const target of judgement.targets) {
            const has = (delivery: Delivery) =>
              delivery.destination === target.destination;
            if (owned.some(has) || created.some(has)) {
              continue;
            }
            const delivery = Delivery.create({
              id: yield* generateDeliveryId.pipe(
                Effect.provideService(SecureRandom.SecureRandom, random),
              ),
              environmentId: request.environmentId,
              requestId: request.id,
              source: request.source,
              target,
              at: now,
            });
            // Owed while nobody may be told of it: due at once, as a
            // replay's is.
            created.push(untold ? delivery.untold(now) : delivery);
          }
        }
        const events: ReadonlyArray<DeliveryEvent> = [
          RequestCheckedAgain.of(
            request,
            verification,
            outcome,
            created.length,
            now,
            by,
          ),
          ...created.map((delivery) => DeliveryCreated.of(delivery)),
        ];
        const stored = yield* requests.recheck({
          routingVersion,
          request,
          verification,
          deliveries: created,
          events,
          at: now,
        });
        if (stored === "routingChanged")
          return yield* scopeChanged(request.source);
        if (!stored) {
          // Another check released it meanwhile: it is answered as it is.
          const current = yield* requests.findById(request.id);
          return {
            checked: asItIs({
              id: request.id,
              source: request.source,
              verification: Option.match(current, {
                onNone: () => null,
                onSome: (found) => found.verification,
              }),
              test: request.test,
            }),
            owed: [] as ReadonlyArray<Delivery>,
          };
        }
        const checked: CheckedAgain = {
          requestId: request.id,
          source: request.source,
          outcome,
          verification,
          deliveries: created.map((delivery) => delivery.id),
          test: request.test,
        };
        return { checked, owed: created };
      });

      const checkAgain = <E>(id: RequestId, judge: Judge<E>, by?: string) =>
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
          const found = yield* requests.findById(id);
          if (Option.isNone(found)) {
            return yield* new RequestNotFound({ id });
          }
          const request = found.value;
          if (!request.held) {
            return asItIs(request);
          }
          const judgement = yield* judge(request);
          const untold = Option.isSome(yield* pauses.pausedSince);
          const { checked, owed } = yield* settle(
            request.summary,
            judgement,
            yield* DateTime.now,
            untold,
            by,
          ).pipe(Effect.catchTag("CheckAgainScopeChanged", Effect.die));
          yield* announce(owed);
          yield* Effect.annotateCurrentSpan({
            "durablehooks.request.checked_again": checked.outcome,
          });
          return checked;
        }).pipe(Effect.withSpan("Rechecks.checkAgain"));

      const checkAgainMatching = <E>(
        query: CheckAgainQuery,
        judge: Judge<E>,
        by?: string,
      ) =>
        Effect.gen(function* () {
          // One more than a batch says whether another is left.
          const ids = yield* requests.held({
            limit: checkAgainBatchSize + 1,
            before: query.before,
            through: query.through,
            source: query.source,
            origin: query.origin,
          });
          const batch = ids.slice(0, checkAgainBatchSize);
          // Every one judged before any is written: a secret that cannot
          // be read fails the call with nothing changed. Each is read in
          // turn and only its summary kept, so a batch never holds a
          // hundred bodies at once.
          const judged = yield* Effect.forEach(batch, (id) =>
            Effect.gen(function* () {
              const found = yield* requests.findById(id);
              if (Option.isNone(found) || !found.value.held) {
                return Option.none();
              }
              const judgement = yield* judge(found.value);
              return Option.some({ request: found.value.summary, judgement });
            }),
          );
          // Nothing is written while any would go where nobody confirmed.
          const expected = query.expect;
          if (expected !== undefined) {
            const elsewhere = judged
              .flatMap(Option.toArray)
              .find(
                ({ judgement }) =>
                  outcomeOf(judgement.verification) !== "held" &&
                  !sameTargets(judgement.targets, expected),
              );
            if (elsewhere !== undefined) {
              return yield* scopeChanged(elsewhere.request.source);
            }
          }
          const now = yield* DateTime.now;
          const untold = Option.isSome(yield* pauses.pausedSince);
          const checked: Array<CheckedAgain> = [];
          const owed: Array<Delivery> = [];
          const last = batch.at(-1);
          let next = ids.length > checkAgainBatchSize && last ? last : null;
          for (const { request, judgement } of judged.flatMap(Option.toArray)) {
            const result = yield* settle(
              request,
              judgement,
              now,
              untold,
              by,
              query.routingVersion,
            ).pipe(
              Effect.catchTag("CheckAgainScopeChanged", (error) => {
                const committed = checked.at(-1);
                if (committed === undefined) return Effect.fail(error);
                // Finish this page at the last committed row. Announce and
                // count it normally. The next page retains the old version
                // and refuses before writing another row.
                next = committed.requestId;
                return Effect.succeed(null);
              }),
            );
            if (result === null) break;
            checked.push(result.checked);
            owed.push(...result.owed);
          }
          yield* announce(owed);
          yield* Effect.annotateCurrentSpan({
            "durablehooks.request.checked_again": checked.length,
          });
          return { checked, next };
        }).pipe(Effect.withSpan("Rechecks.checkAgainMatching"));

      return Rechecks.of({ checkAgain, checkAgainMatching });
    }),
  );
}
