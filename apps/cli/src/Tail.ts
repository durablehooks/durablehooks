/**
 * What `dh tail` has seen, and what is new each time it looks again.
 *
 * `dh tail` watches an environment by asking the API's list endpoints over
 * and over: there is no stream to subscribe to yet. Identifiers sort by
 * creation time (`PrefixedId`), so "new" means an identifier after the
 * newest one seen, and nothing else needs remembering about old items.
 *
 * It shows three things: each request as it is received, each attempt at
 * a delivery that failed and will be retried, and each delivery once it has
 * an outcome. A delivery first seen while pending is kept until it settles,
 * and asked about by itself until then, since it has long left the first
 * page of a busy environment by the time it does. Its attempts are counted
 * as it is watched, so one that keeps failing is not silent for the day its
 * retries take. What was there before tail started is not shown: it is what
 * `dh requests list` is for.
 *
 * Deliveries can wait a long time (one for `dh listen` waits up to an hour
 * for its machine), so following them is bounded: each look asks about at
 * most `followPerLook` of them, those asked about longest ago, and at most
 * `maxFollowed` are kept. Past that, the longest waiting is let go, and its
 * outcome is not shown.
 *
 * The rules are pure, so they are tested without a stack; `newerThan` is
 * the one effect, the paging each look does.
 */
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Effect, Schema } from "effect";

/**
 * One line of `dh tail`, and with `--json` one object per line:
 *
 * - `Received`: a request arrived.
 * - `Retrying`: an attempt at a delivery failed and another is scheduled.
 *   The delivery is as it was then: still pending, its last attempt's
 *   outcome on it, `attemptCount` the attempts so far and `readyAt` when
 *   the next is. One per look that found more attempts than the last: two
 *   failed between two looks are one event.
 * - `Settled`: a delivery has its outcome, delivered or failed.
 */
export const TailEvent = Schema.Union([
  Schema.TaggedStruct("Received", { request: ReceivedRequestSummary }),
  Schema.TaggedStruct("Retrying", { delivery: Delivery }),
  Schema.TaggedStruct("Settled", { delivery: Delivery }),
]);
export type TailEvent = typeof TailEvent.Type;

/** A delivery watched while it is pending, and the attempts seen so far. */
export interface Watched {
  readonly id: DeliveryId;
  readonly attemptCount: number;
}

export interface Seen {
  /** The newest request seen, or `null` when there was none. */
  readonly lastRequest: RequestId | null;
  /** The newest delivery seen, or `null` when there was none. */
  readonly lastDelivery: DeliveryId | null;
  /**
   * Deliveries seen pending since tail started, waiting for an outcome:
   * the one asked about longest ago first.
   */
  readonly pending: ReadonlyArray<Watched>;
}

/** The most pending deliveries one look asks about. */
export const followPerLook = 8;

/** The most pending deliveries followed at once. */
export const maxFollowed = 500;

/** Where tail starts: after the newest of each, as the first pages show. */
export const start = (
  requests: ReadonlyArray<{ readonly id: RequestId }>,
  deliveries: ReadonlyArray<{ readonly id: DeliveryId }>,
): Seen => ({
  lastRequest: requests[0]?.id ?? null,
  lastDelivery: deliveries[0]?.id ?? null,
  pending: [],
});

const isAfter = (id: string, mark: string | null): boolean =>
  mark === null || id > mark;

/**
 * The pending deliveries to ask about in this look, and what has been seen
 * once they have been: they go to the back, so the next look asks others.
 */
export const toFollow = (
  seen: Seen,
): { readonly ask: ReadonlyArray<DeliveryId>; readonly seen: Seen } => {
  const asked = seen.pending.slice(0, followPerLook);
  return {
    ask: asked.map((watched) => watched.id),
    seen: {
      ...seen,
      pending: [...seen.pending.slice(asked.length), ...asked],
    },
  };
};

/**
 * The items of a newest-first page that come after `mark`, and whether the
 * page reached it: when it did not, the next page may hold more new ones.
 */
export const newer = <A extends { readonly id: string }>(
  items: ReadonlyArray<A>,
  mark: string | null,
): { readonly fresh: ReadonlyArray<A>; readonly reachedMark: boolean } => {
  const fresh = items.filter((item) => isAfter(item.id, mark));
  return { fresh, reachedMark: fresh.length < items.length };
};

const byId = <A extends { readonly id: string }>(a: A, b: A) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * A list's item as the arrival it records. The list also says where the
 * request's deliveries stood when it was read, which is no part of the
 * request having arrived, and tail says what becomes of each delivery in
 * an event of its own.
 */
const arrival = (item: ReceivedRequestSummary): ReceivedRequestSummary =>
  new ReceivedRequestSummary({
    id: item.id,
    environmentId: item.environmentId,
    receivedAt: item.receivedAt,
    method: item.method,
    path: item.path,
    query: item.query,
    source: item.source,
    contentType: item.contentType,
    bodySize: item.bodySize,
  });

/** Past `maxFollowed`, lets go of those waiting longest: the oldest ids. */
const withinLimit = (
  followed: ReadonlyArray<Watched>,
): ReadonlyArray<Watched> => {
  if (followed.length <= maxFollowed) {
    return followed;
  }
  const oldest = new Set(
    followed
      .map((watched) => watched.id)
      .sort()
      .slice(0, followed.length - maxFollowed),
  );
  return followed.filter((watched) => !oldest.has(watched.id));
};

/**
 * Takes in what one look found: requests after `lastRequest`, deliveries
 * after `lastDelivery`, and the pending deliveries as they are now. Gives
 * what to show, oldest first, and what has been seen after it.
 */
export const observe = (
  seen: Seen,
  requests: ReadonlyArray<ReceivedRequestSummary>,
  deliveries: ReadonlyArray<Delivery>,
): { readonly seen: Seen; readonly events: ReadonlyArray<TailEvent> } => {
  const events: Array<TailEvent> = [];
  const freshRequests = requests
    .filter((request) => isAfter(request.id, seen.lastRequest))
    .sort(byId);
  for (const request of freshRequests) {
    events.push({ _tag: "Received", request: arrival(request) });
  }

  const waiting = new Map(
    seen.pending.map((watched) => [watched.id, watched.attemptCount]),
  );
  const newlyPending: Array<DeliveryId> = [];
  let lastDelivery = seen.lastDelivery;
  const retrying: Array<Delivery> = [];
  const settled: Array<Delivery> = [];
  for (const delivery of [...deliveries].sort(byId)) {
    const isNew = isAfter(delivery.id, seen.lastDelivery);
    const before = waiting.get(delivery.id);
    if (!isNew && before === undefined) {
      continue;
    }
    if (isNew && isAfter(delivery.id, lastDelivery)) {
      lastDelivery = delivery.id;
    }
    if (delivery.status !== "pending") {
      waiting.delete(delivery.id);
      settled.push(delivery);
      continue;
    }
    // More attempts than last time, and still pending: the last failed,
    // and another is to come.
    if (delivery.attemptCount > (before ?? 0)) {
      retrying.push(delivery);
    }
    if (before === undefined) {
      newlyPending.push(delivery.id);
    }
    waiting.set(delivery.id, delivery.attemptCount);
  }
  // The order they were asked about in is kept, the new ones last.
  const watched = (id: DeliveryId): ReadonlyArray<Watched> => {
    const attemptCount = waiting.get(id);
    return attemptCount === undefined ? [] : [{ id, attemptCount }];
  };
  const kept = withinLimit([
    ...seen.pending.flatMap((each) => watched(each.id)),
    ...newlyPending.flatMap(watched),
  ]);
  for (const delivery of retrying) {
    events.push({ _tag: "Retrying", delivery });
  }
  // In the order the outcomes came, as a person watching would see them.
  settled.sort((a, b) => {
    const at = (d: Delivery) =>
      (d.completedAt ?? d.createdAt).epochMilliseconds;
    return at(a) - at(b) || byId(a, b);
  });
  for (const delivery of settled) {
    events.push({ _tag: "Settled", delivery });
  }

  return {
    seen: {
      lastRequest: freshRequests.at(-1)?.id ?? seen.lastRequest,
      lastDelivery,
      pending: kept,
    },
    events,
  };
};

/** Every item newer than `mark`, across as many pages as that takes. */
export const newerThan = <
  A extends { readonly id: string },
  Id extends string,
  E,
  R,
>(
  page: (
    before: Id | undefined,
  ) => Effect.Effect<
    { readonly items: ReadonlyArray<A>; readonly next: Id | null },
    E,
    R
  >,
  mark: string | null,
): Effect.Effect<ReadonlyArray<A>, E, R> =>
  Effect.gen(function* () {
    const found: Array<A> = [];
    let before: Id | undefined;
    while (true) {
      const { items, next } = yield* page(before);
      const { fresh, reachedMark } = newer(items, mark);
      found.push(...fresh);
      if (reachedMark || next === null) {
        return found;
      }
      before = next;
    }
  });
