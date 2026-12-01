/**
 * An environment's two milestones, told to whoever runs the service once
 * each, for good (docs/notices.md): its first webhook taken
 * (`FirstRequest`), and its first delivery delivered (`FirstDelivery`).
 *
 * The first webhook is a sender's that was taken: a test event is sent by
 * Durablehooks, not a sender, and a webhook held by verification (a bad
 * signature under `enforce`) is stored but given no delivery, so neither
 * is one, and neither is asked about. A held webhook that a check again
 * releases is taken then, and may be the first (`released`), told as of
 * the moment it was released.
 *
 * The object is the only place that sees both happen, and there is one
 * per environment, so it decides, after the call that stored the thing:
 *
 * 1. This instance knows the milestone is behind it: nothing, not even a
 *    read. That is every call once it is decided.
 * 2. Storage holds its key (`durablehooks.noticed.*`): an earlier instance
 *    decided it. Read once per instance.
 * 3. Otherwise the environment's own rows say whether the thing just
 *    stored is the first of its kind (`Firsts.ts`). If it is, the key is
 *    written, and then the notice sent. If something came before it, and before
 *    this instance started, an earlier instance's call stored that one and
 *    has long dealt with it, so the key is written and nothing is sent: an
 *    environment from before this was built says nothing. If what came
 *    before it is this instance's own, its call may still be on its way
 *    here (calls interleave while one waits on a queue), so nothing is
 *    decided, and the next call asks again.
 *
 * Asking of the thing just stored, rather than counting, is what makes
 * exactly one call find the first. The key is what makes it "for good": a
 * first delivered that is replayed, and pending again, does not let the
 * next one delivered be taken for the first.
 *
 * Writing the key before sending is what keeps a notice from being sent
 * twice: once the key is written, no instance asks again. A key that could
 * not be written sends nothing; the notice is owed, and the next call of
 * this instance writes the key and sends it.
 *
 * Nothing here fails or holds up the call it follows: a read or a write
 * that fails is logged and tried again by the next call; the send is the
 * notices queue's, which never fails, and logs and drops what it cannot
 * queue within a second (`QueuedNotices`). Until it is decided a
 * milestone costs a storage read per instance and an indexed read of the
 * database per call; it is decided by the first call of any instance
 * after the one that stored the first.
 *
 * What it gets wrong, rarely, and accepts. A notice the queue would not
 * take is dropped, and one whose call failed to read is never sent: the
 * calls after it are not the first. A notice owed when its instance ends
 * is never sent. Two deliveries delivered in the same millisecond by
 * interleaved calls may both be taken for the first: two notices. A held
 * webhook received before this instance started, released by it, is
 * dated by when it arrived: a webhook whose call reads it before the
 * release's own call decides takes it for an earlier instance's, and
 * nothing is told.
 */
import type { CheckedAgain } from "@durablehooks/delivery/application/CheckedAgain";
import type { Received } from "@durablehooks/delivery/application/Requests";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Notices } from "@durablehooks/notices/application/Notices";
import {
  FirstDelivery,
  FirstRequest,
  type Notice,
} from "@durablehooks/notices/domain/Notice";
import { DateTime, Effect } from "effect";

/** The keys in the object's storage that say a milestone is decided. */
export const firstRequestKey = "durablehooks.noticed.first_request";
export const firstDeliveryKey = "durablehooks.noticed.first_delivery";

/** The object's own key-value storage, as much of it as this needs. */
export interface Storage {
  readonly get: (key: string) => Effect.Effect<unknown, unknown>;
  readonly put: (key: string, value: true) => Effect.Effect<void, unknown>;
}

/**
 * What the rows say of a thing just stored: the first of its kind, or not,
 * and when one before it was stored or completed, if they say
 * (`Firsts.Standing`).
 */
export type Standing =
  | { readonly first: true }
  | { readonly first: false; readonly earlierAt: DateTime.Utc | null };

/** A webhook taken: what the first webhook's notice is told of. */
interface Taken {
  readonly id: RequestId;
  readonly environmentId: EnvironmentId;
  readonly source: string | null;
  /** When it was taken: received, or released by a check again. */
  readonly at: DateTime.Utc;
}

export interface Milestones {
  /**
   * A webhook was stored: a test event, or one held, asks nothing. Never
   * fails.
   */
  readonly received: (received: Received) => Effect.Effect<void>;
  /**
   * Held webhooks were checked again at `at`: the oldest released, if
   * any, may be the first. Never fails.
   */
  readonly released: (
    environmentId: EnvironmentId,
    checked: ReadonlyArray<CheckedAgain>,
    at: DateTime.Utc,
  ) => Effect.Effect<void>;
  /** An attempt was recorded, and this is the delivery now. Never fails. */
  readonly attempted: (delivery: Delivery) => Effect.Effect<void>;
}

export const make = (options: {
  readonly storage: Storage;
  /** When this instance started: what came before it, it did not store. */
  readonly startedAt: DateTime.Utc;
  /** `Firsts.ofRequest`. */
  readonly ofRequest: (id: RequestId) => Effect.Effect<Standing, unknown>;
  /** `Firsts.ofDelivery`. */
  readonly ofDelivery: (id: DeliveryId) => Effect.Effect<Standing, unknown>;
  readonly notices: Notices["Service"];
}): Milestones => {
  const { storage, notices, startedAt } = options;

  /** One milestone: decided once, by the first call that can decide it. */
  const once = <A>(milestone: {
    readonly name: string;
    readonly key: string;
    readonly standing: (subject: A) => Effect.Effect<Standing, unknown>;
    readonly notice: (subject: A) => Notice;
  }) => {
    /** Whether this instance knows the milestone is behind it. */
    let behind = false;
    /** Whether this instance has read the key, and found none. */
    let keyAbsent = false;
    /** The notice of a first found whose key could not be written yet. */
    let owed: Notice | null = null;

    /**
     * Decides it: writes the key, and only then sends the notice, if there
     * is one. While the key is being written no other call decides; if it
     * cannot be, nothing is sent, and the next call tries again.
     */
    const decide = (notice: Notice | null) =>
      Effect.gen(function* () {
        behind = true;
        owed = null;
        yield* storage.put(milestone.key, true).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              behind = false;
              owed = notice;
            }),
          ),
        );
        if (notice !== null) {
          yield* notices.send(notice);
        }
      });

    return (subject: A): Effect.Effect<void> =>
      Effect.suspend(() =>
        behind
          ? Effect.void
          : Effect.gen(function* () {
              if (owed !== null) {
                return yield* decide(owed);
              }
              if (!keyAbsent) {
                if ((yield* storage.get(milestone.key)) === true) {
                  behind = true;
                  return;
                }
                keyAbsent = true;
              }
              const standing = yield* milestone.standing(subject);
              // Decided by another call while this one read.
              if (behind || owed !== null) {
                return;
              }
              if (standing.first) {
                return yield* decide(milestone.notice(subject));
              }
              if (
                standing.earlierAt !== null &&
                DateTime.isLessThan(standing.earlierAt, startedAt)
              ) {
                return yield* decide(null);
              }
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  `could not tell whether this is the environment's ${milestone.name}`,
                  cause,
                ),
              ),
              Effect.withSpan("Milestones.decide", {
                attributes: { "durablehooks.milestone": milestone.name },
              }),
            ),
      );
  };

  const firstRequest = once({
    name: "first webhook",
    key: firstRequestKey,
    // The rows decide whether it counts too (`Firsts.ofRequest`).
    standing: (taken: Taken) => options.ofRequest(taken.id),
    notice: (taken) =>
      new FirstRequest({
        environmentId: taken.environmentId,
        source: taken.source,
        at: taken.at,
      }),
  });

  const firstDelivery = once({
    name: "first delivery",
    key: firstDeliveryKey,
    standing: (delivery: Delivery) => options.ofDelivery(delivery.id),
    notice: (delivery) =>
      new FirstDelivery({
        environmentId: delivery.environmentId,
        via: delivery.via,
        // Delivered, so completed.
        at: delivery.completedAt ?? delivery.createdAt,
      }),
  });

  return {
    received: ({ request }) =>
      request.test || request.held
        ? Effect.void
        : firstRequest({
            id: request.id,
            environmentId: request.environmentId,
            source: request.source,
            at: request.receivedAt,
          }),
    // Only the oldest released can be the first: asked of a newer one, the
    // older would be found before it, and, received before this instance
    // started, decide the milestone with nothing told.
    released: (environmentId, checked, at) => {
      const oldest = checked
        .filter((one) => one.outcome === "released")
        .reduce<CheckedAgain | undefined>(
          (found, one) =>
            found === undefined || one.requestId < found.requestId
              ? one
              : found,
          undefined,
        );
      return oldest === undefined
        ? Effect.void
        : firstRequest({
            id: oldest.requestId,
            environmentId,
            source: oldest.source,
            at,
          });
    },
    // Only a delivery that is delivered can be the first delivered; any
    // other attempt asks nothing, not even storage.
    attempted: (delivery) =>
      delivery.status === "delivered" ? firstDelivery(delivery) : Effect.void,
  };
};
