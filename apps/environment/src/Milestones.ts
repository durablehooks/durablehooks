/**
 * An environment's two milestones, told to whoever runs the service once
 * each, for good (docs/notices.md): its first webhook stored
 * (`FirstRequest`), and its first delivery delivered (`FirstDelivery`).
 *
 * The object is the only place that sees both happen, and there is one
 * per environment, so it decides, after the call that stored the thing:
 *
 * 1. This instance knows the milestone is behind it: nothing, not even a
 *    read. That is every call once it is decided.
 * 2. Storage holds its key (`durablehooks.noticed.*`): an earlier instance
 *    decided it. Read once per instance.
 * 3. Otherwise the environment's own rows say whether the thing just
 *    stored is the first of its kind (`Firsts.ts`). If it is, the notice
 *    is sent and the key written. If something came before it, and before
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
 * Nothing here fails or holds up the call it follows: a read that fails is
 * logged and asked again by the next call; the send is the notices
 * queue's, which never fails and gives up after a second
 * (`QueuedNotices`). Until it is decided a milestone costs a storage read
 * per instance and an indexed read of the database per call; it is
 * decided by the first call of any instance after the one that stored the
 * first.
 *
 * What it gets wrong, rarely, and accepts. A notice the queue would not
 * take, or one whose call failed to read, is never sent: the calls after
 * it are not the first. Two deliveries delivered in the same millisecond
 * by interleaved calls may both be taken for the first: two notices.
 */
import type { Received } from "@durablehooks/delivery/application/Requests";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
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

export interface Milestones {
  /** A webhook was stored. Never fails. */
  readonly received: (received: Received) => Effect.Effect<void>;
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

    const decided = Effect.suspend(() => {
      behind = true;
      return storage.put(milestone.key, true);
    });

    return (subject: A): Effect.Effect<void> =>
      Effect.suspend(() =>
        behind
          ? Effect.void
          : Effect.gen(function* () {
              if (!keyAbsent) {
                if ((yield* storage.get(milestone.key)) === true) {
                  behind = true;
                  return;
                }
                keyAbsent = true;
              }
              const standing = yield* milestone.standing(subject);
              // Decided by another call while this one read.
              if (behind) {
                return;
              }
              if (standing.first) {
                behind = true;
                yield* notices.send(milestone.notice(subject));
                return yield* decided;
              }
              if (
                standing.earlierAt !== null &&
                DateTime.isLessThan(standing.earlierAt, startedAt)
              ) {
                return yield* decided;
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
    standing: (received: Received) => options.ofRequest(received.request.id),
    notice: (received) =>
      new FirstRequest({
        environmentId: received.request.environmentId,
        source: received.request.source,
        at: received.request.receivedAt,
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
    received: firstRequest,
    // Only a delivery that is delivered can be the first delivered; any
    // other attempt asks nothing, not even storage.
    attempted: (delivery) =>
      delivery.status === "delivered" ? firstDelivery(delivery) : Effect.void,
  };
};
