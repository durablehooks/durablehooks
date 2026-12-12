/**
 * Cancelling a delivery by hand, run for real against SQLite in memory:
 * only a pending one nobody holds; what it leaves of the counts, the meter
 * and issues; a replay after it; a pause; and an attempt reported late by
 * a sender whose claim had lapsed (the hand-out model's
 * `LateAttemptIgnored`).
 */
import type { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Cancels } from "@durablehooks/delivery/application/Cancels";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { DeliverySending } from "@durablehooks/delivery/application/DeliverySending";
import { DeliverySettled } from "@durablehooks/delivery/application/DeliverySettled";
import { Issues } from "@durablehooks/delivery/application/Issues";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { describe, expect } from "bun:test";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import {
  claimLease,
  type DeliveryTarget,
  type DeliveryVia,
} from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Duration, Effect, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { attempts, changeLog, usageHours } from "../src/schema.ts";
import {
  receiveInput,
  TestLayer,
  TestQueue,
  TestWakeup,
  testLayerWith,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
/** A destination on the machine running `dh listen`. */
const mine = {
  destination: "mine",
  url: "http://localhost:3000/mine",
  timeoutSeconds: 30,
  via: "listen",
} satisfies DeliveryTarget;

const ok = new Responded({
  status: 200,
  contentType: "text/plain",
  bodyExcerpt: new TextEncoder().encode("ok"),
});
const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

/** No retries: one failed attempt fails a delivery. */
const NoRetries = testLayerWith([]);

const start = Date.UTC(2026, 11, 11, 12, 0, 0);

/** Receives one request for the target and returns its delivery. */
const deliveryFor = (target: DeliveryTarget) =>
  Effect.flatMap(Requests, (requests) =>
    requests.receive(receiveInput({ targets: [target] })),
  ).pipe(Effect.map((received) => received.deliveries[0]!));

/** Reports an attempt, with no claim of its own before it. */
const report = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
  claimId?: ClaimId,
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 42,
          outcome,
        },
        by,
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** Claims a delivery as the dispatcher would, and reports an attempt. */
const attempt = (deliveryId: DeliveryId, outcome: AttemptOutcome) =>
  Effect.gen(function* () {
    const job = Option.getOrThrow(yield* (yield* Deliveries).claim(deliveryId));
    return yield* report(deliveryId, outcome, "dispatch", job.claimId);
  });

/** What was queued since the last time this was asked, and forgets it. */
const queued = Effect.gen(function* () {
  const queue = yield* TestQueue;
  const messages = yield* Ref.get(queue.messages);
  yield* Ref.set(queue.messages, []);
  return messages.map((message) => message.deliveryId);
});

/** The change log's rows about `subjectId`, in order. */
const loggedAbout = (subjectId: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const rows = yield* db.select().from(changeLog).orderBy(asc(changeLog.seq));
    return rows.filter((row) => row.subjectId === subjectId);
  });

/** Every hour of the meter, as stored. */
const meter = Effect.gen(function* () {
  const db = yield* Database;
  return yield* db.select().from(usageHours).orderBy(asc(usageHours.hour));
});

describe("A delivery cancelled by hand", () => {
  it.effect(
    "a delivery waiting for a retry is cancelled: settled, its event logged with who asked, and never queued, claimed or due again",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        const sweep = yield* Sweep;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        const waiting = yield* attempt(deliveryId, serverError);
        expect(waiting.status).toBe("pending");
        yield* queued;

        const cancelled = yield* cancels.cancel(deliveryId, "user_sam");

        expect(cancelled.status).toBe("cancelled");
        expect(cancelled.dueAt).toBeNull();
        expect(cancelled.attemptCount).toBe(1);
        const kinds = (yield* loggedAbout(deliveryId)).map((row) => row.kind);
        expect(kinds.at(-1)).toBe("DeliveryCancelled");
        const event = (yield* loggedAbout(deliveryId)).at(-1)?.payload as {
          readonly by?: string;
          readonly attempts: number;
        };
        expect(event.by).toBe("user_sam");
        expect(event.attempts).toBe(1);

        // Its retry's time comes and goes: nothing is queued, nothing
        // handed out, and nothing is due.
        yield* TestClock.adjust("1 hour");
        yield* sweep.run;
        expect(yield* queued).toEqual([]);
        expect(Option.isNone(yield* deliveries.claim(deliveryId))).toBe(true);
        expect(
          (yield* (yield* DeliveryReads).get(deliveryId)).delivery.status,
        ).toBe("cancelled");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's delivery is cancelled before any machine takes it, and is never taken",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(mine);

        yield* cancels.cancel(deliveryId);

        expect(Option.isNone(yield* deliveries.take)).toBe(true);
        yield* TestClock.adjust("2 hours");
        yield* (yield* Sweep).run;
        expect(
          (yield* (yield* DeliveryReads).get(deliveryId)).delivery,
        ).toMatchObject({ status: "cancelled", attemptCount: 0 });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one a dispatcher holds is left to its attempt, and the caller told it is being sent",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        const before = (yield* (yield* DeliveryReads).get(deliveryId)).delivery;

        const refused = yield* Effect.flip(cancels.cancel(deliveryId));

        expect(refused).toBeInstanceOf(DeliverySending);
        expect(refused.message).toBe(
          "This delivery is being sent. Try again in a moment.",
        );
        expect(
          (yield* (yield* DeliveryReads).get(deliveryId)).delivery,
        ).toEqual(before);
        // The attempt under way settles it, as ever.
        expect(
          (yield* report(deliveryId, ok, "dispatch", job.claimId)).status,
        ).toBe("delivered");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one delivered, failed or cancelled already is refused, and stays as it is",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        yield* TestClock.setTime(start);
        const delivered = yield* deliveryFor(billing);
        yield* attempt(delivered, ok);
        const failed = yield* deliveryFor(billing);
        yield* attempt(failed, serverError);
        const cancelled = yield* deliveryFor(billing);
        yield* cancels.cancel(cancelled);

        const refusals = yield* Effect.forEach(
          [delivered, failed, cancelled],
          (id) => Effect.flip(cancels.cancel(id)),
        );

        expect(
          refusals.map((refusal) =>
            refusal instanceof DeliverySettled ? refusal.status : refusal,
          ),
        ).toEqual(["delivered", "failed", "cancelled"]);
        expect(refusals[0]?.message).toBe(
          "This delivery is delivered already. Replay it to send it again.",
        );
        expect(
          (yield* loggedAbout(cancelled)).filter(
            (row) => row.kind === "DeliveryCancelled",
          ),
        ).toHaveLength(1);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("a delivery that is not there is DeliveryNotFound", () =>
    Effect.gen(function* () {
      const missing = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      const refused = yield* Effect.flip((yield* Cancels).cancel(missing));
      expect(refused).toBeInstanceOf(DeliveryNotFound);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "it counts as neither delivered nor failed, and no longer as pending or retrying; the meter is as the attempts left it",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const activity = yield* ActivityOverview;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* attempt(deliveryId, serverError);
        const meterBefore = yield* meter;
        const retrying = yield* activity.over("24h");
        expect(retrying.pending).toBe(1);

        yield* cancels.cancel(deliveryId);

        const day = yield* activity.over("24h");
        expect(day.delivered).toBe(0);
        expect(day.failed).toBe(0);
        expect(day.pending).toBe(0);
        expect(day.destinations).toMatchObject([
          {
            destination: "billing",
            delivered: 0,
            failed: 0,
            pending: 0,
            retrying: 0,
            nextAttemptAt: null,
          },
        ]);
        expect(yield* meter).toEqual(meterBefore);
        // Listed and counted under its own state, and no other.
        expect(
          (yield* reads.list({ limit: 10, status: "cancelled" })).items.map(
            (delivery) => delivery.id,
          ),
        ).toEqual([deliveryId]);
        expect(
          (yield* reads.list({ limit: 10, status: "pending" })).items,
        ).toEqual([]);
        expect((yield* reads.count({ status: "cancelled" })).count).toBe(1);
        expect((yield* reads.count({ status: "failed" })).count).toBe(0);
        // Its request says it has one cancelled delivery.
        const page = yield* (yield* Requests).list({ limit: 10 });
        expect(page.items[0]?.deliveries).toEqual({
          pending: 0,
          delivered: 0,
          failed: 0,
          cancelled: 1,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "it opens no issue, and leaves the one its failure opened as it was",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const issues = yield* Issues;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* attempt(deliveryId, serverError);
        const before = (yield* issues.list({ limit: 10 })).items;
        expect(before).toHaveLength(1);

        yield* cancels.cancel(deliveryId);

        expect((yield* issues.list({ limit: 10 })).items).toEqual(before);
        const fresh = yield* deliveryFor(billing);
        yield* cancels.cancel(fresh);
        expect((yield* issues.list({ limit: 10 })).items).toEqual(before);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "replayed, it is pending again, queued and claimed as any replayed delivery",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const replays = yield* Replays;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* cancels.cancel(deliveryId);
        yield* queued;

        yield* TestClock.adjust("1 hour");
        const replayed = yield* replays.replay(deliveryId, "user_sam");

        expect(replayed.status).toBe("pending");
        expect(yield* queued).toEqual([deliveryId]);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        expect(
          (yield* report(deliveryId, ok, "dispatch", job.claimId)).status,
        ).toBe("delivered");
        const replayedEvent = (yield* loggedAbout(deliveryId)).find(
          (row) => row.kind === "DeliveryReplayed",
        )?.payload as { readonly previousStatus: string };
        expect(replayedEvent.previousStatus).toBe("cancelled");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "it works while the environment is paused, and asks for no wake-up",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const pauses = yield* Pauses;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* pauses.pause;
        const wakeup = yield* TestWakeup;
        yield* Ref.set(wakeup.at, Option.none());

        const cancelled = yield* cancels.cancel(deliveryId);

        expect(cancelled.status).toBe("cancelled");
        expect(Option.isNone(yield* Ref.get(wakeup.at))).toBe(true);
        yield* pauses.resume;
        yield* queued;
        yield* TestClock.adjust("1 minute");
        yield* (yield* Sweep).run;
        expect(yield* queued).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a dispatcher whose claim lapsed while it sent reports too late: its attempt neither settles the cancelled delivery nor schedules a retry",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        const db = yield* Database;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        yield* TestClock.adjust(claimLease);

        const cancelled = yield* cancels.cancel(deliveryId);
        expect(cancelled.claimedUntil).toBeNull();
        const late = yield* report(
          deliveryId,
          serverError,
          "dispatch",
          job.claimId,
        );

        expect(late).toEqual(cancelled);
        expect(yield* db.select().from(attempts)).toEqual([]);
        // And a replay of it is not settled by that sender's report either.
        yield* (yield* Replays).replay(deliveryId);
        const replacement = Option.getOrThrow(
          yield* deliveries.claim(deliveryId),
        );
        const after = yield* report(deliveryId, ok, "dispatch", job.claimId);
        expect(after.status).toBe("pending");
        expect(after.attemptCount).toBe(0);
        expect(
          (yield* report(deliveryId, ok, "dispatch", replacement.claimId))
            .status,
        ).toBe("delivered");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine that reports after its claim lapsed and the delivery was cancelled is not heard",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(mine);
        const job = Option.getOrThrow(yield* deliveries.take);
        yield* TestClock.adjust(Duration.sum(claimLease, Duration.seconds(1)));

        yield* cancels.cancel(deliveryId);
        const late = yield* report(deliveryId, ok, "listen", job.claimId);

        expect(late.status).toBe("cancelled");
        expect(late.attemptCount).toBe(0);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "cancelAll says what became of each: cancelled, being sent, or settled",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const owed = yield* deliveryFor(billing);
        const held = yield* deliveryFor(billing);
        yield* deliveries.claim(held);
        const done = yield* deliveryFor(billing);
        yield* attempt(done, ok);
        const read = yield* Effect.forEach([owed, held, done], (id) =>
          Effect.map(reads.get(id), (detail) => detail.delivery),
        );

        const result = yield* cancels.cancelAll(read, "user_sam");

        expect(result.cancelled.map((delivery) => delivery.id)).toEqual([owed]);
        expect(result.sending.map((delivery) => delivery.id)).toEqual([held]);
        expect(result.settled.map((delivery) => delivery.id)).toEqual([done]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "cancelAll cancels a delivery that changed since it was read and that nobody holds now, and leaves one claimed since",
    () =>
      Effect.gen(function* () {
        const cancels = yield* Cancels;
        const deliveries = yield* Deliveries;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const retried = yield* deliveryFor(billing);
        const claimed = yield* deliveryFor(billing);
        const read = yield* Effect.forEach([retried, claimed], (id) =>
          Effect.map(reads.get(id), (detail) => detail.delivery),
        );
        // After the read: one is attempted and waits for its retry, held
        // by nobody; the other is claimed and being sent.
        yield* attempt(retried, serverError);
        yield* deliveries.claim(claimed);

        const result = yield* cancels.cancelAll(read, "user_sam");

        expect(result.cancelled.map((delivery) => delivery.id)).toEqual([
          retried,
        ]);
        expect(result.cancelled[0]?.attemptCount).toBe(1);
        expect(result.sending.map((delivery) => delivery.id)).toEqual([
          claimed,
        ]);
        expect((yield* reads.get(retried)).delivery.status).toBe("cancelled");
        expect((yield* reads.get(claimed)).delivery.status).toBe("pending");
      }).pipe(Effect.provide(TestLayer)),
  );
});
