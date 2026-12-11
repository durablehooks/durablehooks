/**
 * Whether a request, or a delivery, is the environment's first of its
 * kind, as its own rows say: what the environment's object asks before it
 * tells whoever runs the service of a milestone (docs/notices.md,
 * "`FirstRequest`" and "`FirstDelivery`").
 *
 * Each asks of the one thing it was just given, not "how many are there
 * now": calls interleave in an object while one waits on a queue, so two
 * webhooks stored together could each count two afterwards, and neither
 * would be the first. "Nothing before this one" is true of exactly one.
 * When something did come before it, the answer says when, so the object
 * can tell whether that one was handled by an earlier instance of it
 * (`apps/environment/src/Milestones.ts`).
 *
 * - A request is the first when it counts and no stored request that
 *   counts has a lower identifier. Identifiers sort by the time they were
 *   made, those made in the same millisecond included. Requests are
 *   deleted only once a retention ages them out, a day after they arrived
 *   at the soonest, long after the call after the first has written the
 *   milestone's key, which decides it for good whatever the rows say
 *   later. A request counts when a sender sent it and it was taken:
 *   a test event (sent by Durablehooks) never counts, nor does a request
 *   held by verification (failed under `enforce`, given no delivery) while
 *   it is held. One released by a check again counts from then on.
 * - A delivery is the first delivered when it is delivered and no other
 *   delivered delivery was completed before it (the identifier breaks a
 *   tie in the millisecond). The first delivered is not the first made: an
 *   older delivery may still be retrying.
 *
 * Like `ChangeLog` and `RecordedEnvironmentId`, these are reads for the
 * host, behind no port: no use case decides anything from them. Each
 * stops at the first row it finds, so on an environment with a long
 * history it reads a row or two. A delivery's walks the table from its
 * oldest row, since no index of delivered ones is kept (one would be
 * written by every attempt): the first delivered delivery reads past every
 * delivery that failed or waits before it, once, as the milestone is then
 * decided for good.
 */
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { deliveries, requests } from "./schema.ts";

/** What its own rows say of something just stored. */
export type Standing =
  /** Nothing of its kind came before it. */
  | { readonly first: true }
  /**
   * Something did: one of them, when it was stored or completed, or `null`
   * when the rows do not say (the request does not count, the delivery is
   * not delivered at all).
   */
  | { readonly first: false; readonly earlierAt: DateTime.Utc | null };

const first: Standing = { first: true };

const after = (millis: number | null): Standing => ({
  first: false,
  earlierAt: millis === null ? null : DateTime.makeUnsafe(millis),
});

/**
 * Whether a request counts toward the first webhook: a sender's, not a
 * test event, and not held. Written to be true of a row whose verdict
 * columns are `NULL` (never checked), which a bare `NOT (... AND ...)`
 * would not be.
 */
const counts = and(
  eq(requests.test, false),
  or(
    isNull(requests.verification),
    ne(requests.verification, "failed"),
    isNull(requests.verificationMode),
    ne(requests.verificationMode, "enforce"),
  ),
);

/**
 * Whether this request counts with no request that counts stored before
 * it, and if one was, when. One that does not count (a test event, a held
 * request, one not stored) is not the first, and says nothing more.
 */
export const ofRequest = (id: RequestId) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const [self] = yield* db
      .select({ id: requests.id })
      .from(requests)
      .where(and(eq(requests.id, id), counts))
      .limit(1);
    if (self === undefined) {
      return after(null);
    }
    const [earlier] = yield* db
      .select({ receivedAt: requests.receivedAt })
      .from(requests)
      .where(and(lt(requests.id, id), counts))
      .limit(1);
    return earlier === undefined ? first : after(earlier.receivedAt);
  }).pipe(failAs("Firsts.ofRequest"), Effect.withSpan("Firsts.ofRequest"));

/**
 * Whether this delivery is delivered with no other delivered delivery
 * completed before it, and if one was, when.
 */
export const ofDelivery = (id: DeliveryId) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const [self] = yield* db
      .select({
        status: deliveries.status,
        completedAt: deliveries.completedAt,
      })
      .from(deliveries)
      .where(eq(deliveries.id, id))
      .limit(1);
    if (
      self === undefined ||
      self.status !== "delivered" ||
      self.completedAt === null
    ) {
      return after(null);
    }
    const [earlier] = yield* db
      .select({ completedAt: deliveries.completedAt })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.status, "delivered"),
          ne(deliveries.id, id),
          or(
            lt(deliveries.completedAt, self.completedAt),
            and(
              eq(deliveries.completedAt, self.completedAt),
              lt(deliveries.id, id),
            ),
          ),
        ),
      )
      .limit(1);
    return earlier === undefined ? first : after(earlier.completedAt);
  }).pipe(failAs("Firsts.ofDelivery"), Effect.withSpan("Firsts.ofDelivery"));
