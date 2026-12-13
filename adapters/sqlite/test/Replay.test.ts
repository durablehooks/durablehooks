/**
 * Replays, run for real against SQLite in memory: a delivery replayed by
 * hand whatever its status, failed deliveries replayed in bounded batches,
 * and a request replayed to where routing sends its source now.
 */
import type { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import { expectationOf } from "@durablehooks/delivery/application/ReplayConditions";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { ReplayStale } from "@durablehooks/delivery/application/ReplayStale";
import { RequestUnverified } from "@durablehooks/delivery/application/RequestUnverified";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { Timelines } from "@durablehooks/delivery/application/Timelines";
import { DestinationMoved } from "@durablehooks/delivery/application/DestinationMoved";
import { describe, expect } from "bun:test";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import {
  type DeliveryTarget,
  type DeliveryVia,
  maxWaitForMachine,
  requeueAfter,
} from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { it } from "@durablehooks/testing/it";
import { asc, eq } from "drizzle-orm";
import { DateTime, Duration, Effect, Option, Random, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import {
  changeLog,
  deliveries as deliveriesTable,
  requests as requestsTable,
} from "../src/schema.ts";
import {
  receiveInput,
  TestLayer,
  TestListeners,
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
const audit = {
  destination: "audit",
  url: "https://audit.example.com/in",
  timeoutSeconds: 5,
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

const start = Date.UTC(2026, 10, 26, 12, 0, 0);
const after = (duration: Duration.Input) =>
  new Date(
    start + Duration.toMillis(Duration.fromInputUnsafe(duration)),
  ).toISOString();

/** Receives one request for the targets. */
const receiveFor = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.flatMap(Requests, (requests) =>
    requests.receive(receiveInput({ targets })),
  );

/** Receives one request for the targets and returns its first delivery. */
const deliveryFor = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.map(receiveFor(...targets), (received) => received.deliveries[0]!);

/** Claims a delivery as its sender would, and reports an attempt at it. */
const attempt = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const claimed = yield* by === "dispatch"
      ? deliveries.claim(deliveryId)
      : deliveries.take;
    return yield* report(
      deliveryId,
      outcome,
      by,
      Option.getOrUndefined(claimed)?.claimId,
    );
  });

/** Reports an attempt with no claim before it, as a late copy would be. */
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

/** Every jitter drawn is 0. */
const noJitter = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Random.Random, {
    nextDoubleUnsafe: () => 0,
    nextIntUnsafe: () => 0,
  });

/** What was queued since the last time this was asked, and forgets it. */
const queued = Effect.gen(function* () {
  const queue = yield* TestQueue;
  const messages = yield* Ref.get(queue.messages);
  yield* Ref.set(queue.messages, []);
  return messages.map((message) => message.deliveryId);
});

const nudges = Effect.flatMap(TestListeners, (listeners) =>
  Ref.get(listeners.nudges),
);

/** The time the environment last asked to be woken at, as ISO text. */
const wakeAt = Effect.gen(function* () {
  const wakeup = yield* TestWakeup;
  return Option.getOrNull(
    Option.map(yield* Ref.get(wakeup.at), DateTime.formatIso),
  );
});

/** The change log's kinds, in order, for one subject. */
const kindsOf = (subjectId: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const log = yield* db.select().from(changeLog).orderBy(asc(changeLog.seq));
    return log
      .filter((row) => row.subjectId === subjectId)
      .map((row) => row.kind);
  });

/** The request each row about `subjectId` names, in order. */
const requestsNamedBy = (subjectId: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const log = yield* db.select().from(changeLog).orderBy(asc(changeLog.seq));
    return log
      .filter((row) => row.subjectId === subjectId)
      .map((row) => (row.payload as { requestId?: string }).requestId);
  });

describe("A delivery replayed by hand", () => {
  it.effect(
    "a failed one is pending and queued again, at the start of its schedule, and its next attempt is one more of its own",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const sweep = yield* Sweep;
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const db = yield* Database;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        // Two attempts, a second apart, and then it failed.
        yield* attempt(deliveryId, serverError);
        yield* TestClock.adjust("1 second");
        yield* sweep.run;
        const failed = yield* attempt(deliveryId, serverError);
        yield* queued;
        yield* Ref.set((yield* TestWakeup).at, Option.none());

        yield* TestClock.setTime(start + Duration.toMillis(Duration.hours(1)));
        const replayed = yield* replays.replay(deliveryId);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));

        expect(failed.status).toBe("failed");
        expect(failed.retries).toBe(1);
        expect(replayed.id).toBe(deliveryId);
        expect(replayed.status).toBe("pending");
        expect(replayed.retries).toBe(0);
        expect(replayed.attemptCount).toBe(2);
        expect(replayed.lastOutcome).toBe("Responded");
        expect(DateTime.formatIso(replayed.readyAt)).toBe(after("1 hour"));
        expect(yield* queued).toEqual([deliveryId]);
        expect(yield* wakeAt).toBe(
          after(Duration.sum(Duration.hours(1), requeueAfter)),
        );
        expect(job.headers["x-durablehooks-attempt"]).toBe("3");
        expect(log.at(-1)?.kind).toBe("DeliveryReplayed");
        expect(log.at(-1)?.payload).toMatchObject({
          deliveryId,
          previousStatus: "failed",
          nextDueAt: after(Duration.sum(Duration.hours(1), requeueAfter)),
        });

        // Its schedule starts again: the next failure is retried.
        const retried = yield* report(
          deliveryId,
          serverError,
          "dispatch",
          job.claimId,
        );
        expect(retried.status).toBe("pending");
        expect(retried.retries).toBe(1);
        expect(
          (yield* reads.get(deliveryId)).attempts.map((each) => each.number),
        ).toEqual([1, 2, 3]);
      }).pipe(noJitter, Effect.provide(testLayerWith([Duration.seconds(1)]))),
  );

  it.effect(
    "a delivered one is attempted again, as the same delivery, and its second settling is counted",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* attempt(deliveryId, ok);

        const replayed = yield* replays.replay(deliveryId);
        const again = yield* attempt(deliveryId, ok);
        const detail = yield* reads.get(deliveryId);
        const day = yield* activity.over("24h");

        expect(replayed.status).toBe("pending");
        expect(replayed.completedAt).toBeNull();
        expect(again.status).toBe("delivered");
        expect(detail.attempts.map((each) => each.number)).toEqual([1, 2]);
        expect((yield* reads.list({ limit: 10 })).items).toHaveLength(1);
        expect(day.delivered).toBe(2);
        expect(day.pending).toBe(0);
        expect(yield* kindsOf(deliveryId)).toEqual([
          "DeliveryCreated",
          "AttemptRecorded",
          "DeliveryReplayed",
          "AttemptRecorded",
        ]);
        // Each names the request it is about, so a watcher can tell which
        // request's page it touches.
        expect(yield* requestsNamedBy(deliveryId)).toEqual([
          detail.delivery.requestId,
          detail.delivery.requestId,
          detail.delivery.requestId,
          detail.delivery.requestId,
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one waiting for a retry is brought forward to now, and its schedule restarts",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const sweep = yield* Sweep;
        const replays = yield* Replays;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(billing);
        yield* attempt(deliveryId, serverError);
        // Its first retry, 30 seconds on, fails too: the next is 2 minutes off.
        yield* TestClock.adjust("30 seconds");
        yield* sweep.run;
        const waiting = yield* attempt(deliveryId, serverError);
        yield* queued;

        const early = yield* deliveries.claim(deliveryId);
        const replayed = yield* replays.replay(deliveryId);

        expect(waiting.status).toBe("pending");
        expect(waiting.retries).toBe(2);
        expect(Option.isNone(early)).toBe(true);
        expect(replayed.retries).toBe(0);
        expect(DateTime.formatIso(waiting.readyAt)).toBe(after("150 seconds"));
        expect(DateTime.formatIso(replayed.readyAt)).toBe(after("30 seconds"));
        expect(yield* queued).toEqual([deliveryId]);
        expect(Option.isSome(yield* deliveries.claim(deliveryId))).toBe(true);
        expect((yield* kindsOf(deliveryId)).at(-1)).toBe("DeliveryReplayed");
      }).pipe(noJitter, Effect.provide(TestLayer)),
  );

  it.effect(
    "one being sent right now is left exactly as it is, and nothing is queued",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const deliveryId = yield* deliveryFor(billing);
        yield* deliveries.claim(deliveryId);
        const before = (yield* reads.get(deliveryId)).delivery;
        yield* queued;

        const replayed = yield* replays.replay(deliveryId);

        expect(replayed).toEqual(before);
        expect((yield* reads.get(deliveryId)).delivery).toEqual(before);
        expect(yield* queued).toEqual([]);
        expect(yield* kindsOf(deliveryId)).toEqual(["DeliveryCreated"]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one already pending and ready is only queued again, and nothing is written",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const deliveryId = yield* deliveryFor(billing);
        const before = (yield* reads.get(deliveryId)).delivery;
        yield* queued;

        const replayed = yield* replays.replay(deliveryId);

        expect(replayed).toEqual(before);
        expect(yield* queued).toEqual([deliveryId]);
        expect(yield* kindsOf(deliveryId)).toEqual(["DeliveryCreated"]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's is offered again: the machine is nudged, takes it, and it is given up an hour after the replay",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const sweep = yield* Sweep;
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        yield* TestClock.setTime(start);
        const deliveryId = yield* deliveryFor(mine);
        yield* attempt(deliveryId, serverError, "listen");
        const nudgedBefore = yield* nudges;

        yield* TestClock.setTime(start + Duration.toMillis(Duration.hours(3)));
        const replayed = yield* replays.replay(deliveryId);
        // A late copy of the attempt before the replay is not a new one.
        const lateCopy = yield* report(deliveryId, serverError, "listen");
        const taken = yield* deliveries.take;
        // Not taken back: its claim lapses, and the hour runs out.
        yield* TestClock.setTime(
          start +
            Duration.toMillis(Duration.sum(Duration.hours(3), requeueAfter)),
        );
        const nearlyAnHour = yield* sweep.run;
        yield* TestClock.setTime(
          start +
            Duration.toMillis(
              Duration.sum(Duration.hours(3), maxWaitForMachine),
            ),
        );
        const anHour = yield* sweep.run;
        const detail = yield* reads.get(deliveryId);

        expect(replayed.status).toBe("pending");
        expect((yield* nudges) - nudgedBefore).toBeGreaterThanOrEqual(1);
        expect(yield* queued).toEqual([]);
        expect(lateCopy.attemptCount).toBe(1);
        expect(Option.getOrThrow(taken).deliveryId).toBe(deliveryId);
        expect(Option.getOrThrow(taken).headers["x-durablehooks-attempt"]).toBe(
          "2",
        );
        expect(nearlyAnHour.givenUp).toEqual([]);
        expect(anHour.givenUp).toEqual([deliveryId]);
        expect(detail.delivery.status).toBe("failed");
        expect(detail.attempts).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an unknown delivery is not found", () =>
    Effect.gen(function* () {
      const replays = yield* Replays;
      const unknown = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

      expect(yield* replays.replay(unknown).pipe(Effect.flip)).toBeInstanceOf(
        DeliveryNotFound,
      );
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Failed deliveries replayed in bulk", () => {
  it.effect(
    "only failed ones, only to the destination named, only since the time given",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        yield* TestClock.setTime(start);
        const old = yield* deliveryFor(billing);
        yield* attempt(old, serverError);
        yield* TestClock.adjust("1 hour");
        const failed = yield* deliveryFor(billing);
        yield* attempt(failed, serverError);
        const elsewhere = yield* deliveryFor(audit);
        yield* attempt(elsewhere, serverError);
        const delivered = yield* deliveryFor(billing);
        yield* attempt(delivered, ok);
        const pending = yield* deliveryFor(billing);
        yield* queued;

        const batch = yield* replays.replayMatching({
          status: "failed",
          destination: "billing",
          since: DateTime.makeUnsafe(start + 1),
        });
        const status = (id: DeliveryId) =>
          Effect.map(reads.get(id), (detail) => detail.delivery.status);

        expect(batch).toEqual({
          replayed: [failed],
          next: null,
          withheld: [],
          moved: [],
        });
        expect(yield* queued).toEqual([failed]);
        expect(yield* status(failed)).toBe("pending");
        expect(yield* status(old)).toBe("failed");
        expect(yield* status(elsewhere)).toBe("failed");
        expect(yield* status(delivered)).toBe("delivered");
        expect(yield* kindsOf(pending)).toEqual(["DeliveryCreated"]);

        const all = yield* replays.replayMatching({ status: "failed" });
        expect(all.replayed).toEqual([elsewhere, old]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "at most 100 a call, newest first, and the cursor reaches the rest",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const requests = yield* Requests;
        const targets = Array.from({ length: 130 }, (_, index) => ({
          ...billing,
          destination: `d${index}`,
        }));
        const received = yield* requests.receive(receiveInput({ targets }));
        for (const deliveryId of received.deliveries) {
          yield* attempt(deliveryId, serverError);
        }
        yield* queued;

        const first = yield* replays.replayMatching({ status: "failed" });
        const firstQueued = yield* queued;
        const second = yield* replays.replayMatching({
          status: "failed",
          before: first.next ?? undefined,
        });
        const newestFirst = [...received.deliveries].reverse();

        expect(first.replayed).toEqual(newestFirst.slice(0, 100));
        expect(first.next).toBe(newestFirst[99]!);
        expect(firstQueued).toHaveLength(100);
        expect(second.replayed).toEqual(newestFirst.slice(100));
        expect(second.next).toBeNull();
        expect(
          (yield* reads.list({ limit: 1, status: "failed" })).items,
        ).toEqual([]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("with nothing failed, nothing is replayed", () =>
    Effect.gen(function* () {
      const replays = yield* Replays;
      const deliveryId = yield* deliveryFor(billing);
      yield* attempt(deliveryId, ok);
      yield* queued;

      expect(yield* replays.replayMatching({ status: "failed" })).toEqual({
        replayed: [],
        next: null,
        withheld: [],
        moved: [],
      });
      expect(yield* queued).toEqual([]);
    }).pipe(Effect.provide(NoRetries)),
  );
});

describe("A request replayed to where routing sends it now", () => {
  /** The request's `delivery_count`, as stored. */
  const deliveryCount = (id: RequestId) =>
    Effect.gen(function* () {
      const db = yield* Database;
      const rows = yield* db
        .select({ count: requestsTable.deliveryCount })
        .from(requestsTable)
        .where(eq(requestsTable.id, id));
      return rows[0]?.count;
    });

  it.effect(
    "reopens the deliveries it has, creates the ones it lacks, and leaves the rest alone",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        yield* TestClock.setTime(start);
        const received = yield* receiveFor(billing, audit);
        const [billingId, auditId] = received.deliveries as [
          DeliveryId,
          DeliveryId,
        ];
        yield* attempt(billingId, serverError);
        yield* attempt(auditId, ok);
        yield* queued;
        yield* TestClock.adjust("1 hour");

        // Routing now sends the source to billing and mine, not audit.
        const replayed = yield* replays.replayRequest({
          id: received.request.id,
          targets: [billing, mine],
        });
        const owed = yield* reads.ofRequest(received.request.id);
        const created = replayed[1]!;

        expect(replayed.map((each) => [each.destination, each.status])).toEqual(
          [
            ["billing", "pending"],
            ["mine", "pending"],
          ],
        );
        expect(replayed[0]?.id).toBe(billingId);
        expect(DateTime.formatIso(created.createdAt)).toBe(after("1 hour"));
        expect(created.via).toBe("listen");
        expect(created.source).toBe("stripe");
        expect(owed.map((each) => each.delivery.destination).sort()).toEqual([
          "audit",
          "billing",
          "mine",
        ]);
        expect(
          owed.find((each) => each.delivery.id === auditId)?.delivery.status,
        ).toBe("delivered");
        expect(yield* queued).toEqual([billingId]);
        expect(yield* nudges).toBe(1);
        expect(yield* deliveryCount(received.request.id)).toBe(3);
        expect(yield* kindsOf(created.id)).toEqual(["DeliveryCreated"]);
        expect((yield* kindsOf(billingId)).at(-1)).toBe("DeliveryReplayed");
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "one routing sent nowhere is given its delivery, and leaves the list of requests with none",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const requests = yield* Requests;
        const unrouted = yield* receiveFor();
        const before = yield* requests.list({ limit: 10, deliveries: "none" });

        const replayed = yield* replays.replayRequest({
          id: unrouted.request.id,
          targets: [billing],
        });
        const afterwards = yield* requests.list({
          limit: 10,
          deliveries: "none",
        });
        const listed = yield* requests.list({ limit: 10 });

        expect(before.items.map((item) => item.id)).toEqual([
          unrouted.request.id,
        ]);
        expect(replayed.map((each) => each.destination)).toEqual(["billing"]);
        expect(afterwards.items).toEqual([]);
        expect(listed.items[0]?.deliveries).toEqual({
          pending: 1,
          delivered: 0,
          failed: 0,
          cancelled: 0,
        });
        expect(yield* deliveryCount(unrouted.request.id)).toBe(1);
        expect(yield* queued).toEqual([replayed[0]!.id]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "narrowed to one destination, it touches only that one; with no targets, nothing",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const received = yield* receiveFor(billing, audit);
        for (const deliveryId of received.deliveries) {
          yield* attempt(deliveryId, serverError);
        }
        yield* queued;

        const narrowed = yield* replays.replayRequest({
          id: received.request.id,
          targets: [audit],
        });
        const none = yield* replays.replayRequest({
          id: received.request.id,
          targets: [],
        });
        const owed = yield* reads.ofRequest(received.request.id);

        expect(narrowed.map((each) => each.destination)).toEqual(["audit"]);
        expect(none).toEqual([]);
        expect(
          owed.map((each) => [each.delivery.destination, each.delivery.status]),
        ).toEqual([
          ["billing", "failed"],
          ["audit", "pending"],
        ]);
        expect(yield* deliveryCount(received.request.id)).toBe(2);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("an unknown request is not found", () =>
    Effect.gen(function* () {
      const replays = yield* Replays;
      const unknown = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

      expect(
        yield* replays
          .replayRequest({ id: unknown, targets: [billing] })
          .pipe(Effect.flip),
      ).toBeInstanceOf(RequestNotFound);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("A replay under the source's check as routing has it now", () => {
  const enforcing = { enforced: ["stripe"] };
  const checked = (status: "verified" | "failed", mode: "enforce" | "report") =>
    new Verification({
      status,
      mode,
      reason: status === "failed" ? "NoMatch" : null,
      scheme: "standard-webhooks",
      check: { steps: [], verdict: { _tag: "Verified" } },
    });

  it.effect(
    "a request stored unchecked, or failed while its source only reported, is refused by request, by delivery and in bulk once the source enforces; its record is left as it was",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const requests = yield* Requests;
        const reads = yield* DeliveryReads;
        // Stored unchecked and delivered to billing; a second failed under
        // `report` and failed at billing.
        const unchecked = yield* requests.receive(
          receiveInput({ targets: [billing] }),
        );
        const reported = yield* requests.receive(
          receiveInput({
            targets: [billing],
            verification: checked("failed", "report"),
          }),
        );
        yield* attempt(unchecked.deliveries[0]!, ok);
        yield* attempt(reported.deliveries[0]!, serverError);
        yield* queued;

        const byRequest = yield* replays
          .replayRequest({
            id: unchecked.request.id,
            targets: [billing, audit],
            policy: enforcing,
          })
          .pipe(Effect.flip);
        const byDelivery = yield* replays
          .replay(reported.deliveries[0]!, undefined, { policy: enforcing })
          .pipe(Effect.flip);
        const bulk = yield* replays.replayMatching(
          { status: "failed" },
          undefined,
          enforcing,
        );
        const stored = yield* requests.get(unchecked.request.id);

        expect(byRequest).toBeInstanceOf(RequestUnverified);
        expect(byRequest).toMatchObject({ source: "stripe" });
        expect(byDelivery).toBeInstanceOf(RequestUnverified);
        expect(bulk).toEqual({
          replayed: [],
          next: null,
          withheld: [reported.deliveries[0]!],
          moved: [],
        });
        expect(yield* queued).toEqual([]);
        expect(
          (yield* reads.ofRequest(unchecked.request.id)).map(
            (each) => each.delivery.destination,
          ),
        ).toEqual(["billing"]);
        expect(stored.verification).toBeNull();
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a verified request is replayed under enforcement, and any request to a source that does not enforce",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const requests = yield* Requests;
        const verified = yield* requests.receive(
          receiveInput({
            targets: [billing],
            verification: checked("verified", "enforce"),
          }),
        );
        const unchecked = yield* requests.receive(
          receiveInput({ targets: [billing] }),
        );
        for (const each of [verified, unchecked]) {
          yield* attempt(each.deliveries[0]!, serverError);
        }
        yield* queued;

        const allowed = yield* replays.replayRequest({
          id: verified.request.id,
          targets: [billing, audit],
          policy: enforcing,
        });
        const unprotected = yield* replays.replay(
          unchecked.deliveries[0]!,
          undefined,
          { policy: { enforced: ["github"] } },
        );

        expect(allowed.map((each) => each.destination)).toEqual([
          "billing",
          "audit",
        ]);
        expect(unprotected.status).toBe("pending");
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "the plan says where it would go, the origin without path or query, the delivery there, and the refusal; it stores nothing",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const requests = yield* Requests;
        const secretPath = {
          ...audit,
          url: "https://user:pw@audit.example.com/in/tok_secret?key=k",
        };
        const received = yield* requests.receive(
          receiveInput({ targets: [billing] }),
        );
        yield* attempt(received.deliveries[0]!, ok);
        yield* queued;

        const plan = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 7,
          targets: [billing, secretPath],
        });
        const refused = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 7,
          targets: [billing],
          policy: enforcing,
        });

        expect(plan.routingVersion).toBe(7);
        expect(plan.refusal).toBeNull();
        expect(
          plan.targets.map((each) => [
            each.destination,
            each.origin,
            each.delivery?.status ?? null,
            each.delivery?.attemptCount ?? null,
          ]),
        ).toEqual([
          ["billing", "http://localhost:3000", "delivered", 1],
          ["audit", "https://audit.example.com", null, null],
        ]);
        expect(JSON.stringify(plan)).not.toContain("tok_secret");
        expect(JSON.stringify(plan)).not.toContain("pw");
        expect(refused.refusal).toBe("unverified");
        expect(yield* queued).toEqual([]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "confirmed against what was shown: a destination added since, or a delivery that moved on, stores and sends nothing; the same plan read again replays exactly it",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const reads = yield* DeliveryReads;
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        yield* queued;
        const shown = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 1,
          targets: [billing],
        });
        const expected = expectationOf(shown).targets;

        // `dh` connects audit while the question is open.
        const widened = yield* replays
          .replayRequest({
            id: received.request.id,
            targets: [billing, audit],
            expect: expected,
          })
          .pipe(Effect.flip);
        // Another tab replays billing, and it fails again.
        yield* replays.replay(billingId);
        yield* attempt(billingId, serverError);
        yield* queued;
        const moved = yield* replays
          .replayRequest({
            id: received.request.id,
            targets: [billing],
            expect: expected,
          })
          .pipe(Effect.flip);
        const movedOne = yield* replays
          .replay(billingId, undefined, {
            expect: { status: "failed", attemptCount: 1 },
          })
          .pipe(Effect.flip);
        const attemptsBefore = (yield* reads.get(billingId)).delivery
          .attemptCount;

        expect(widened).toBeInstanceOf(ReplayStale);
        expect(widened).toMatchObject({ reason: "routing" });
        expect(moved).toMatchObject({
          _tag: "ReplayStale",
          reason: "delivery",
        });
        expect(movedOne).toMatchObject({
          _tag: "ReplayStale",
          reason: "delivery",
        });
        expect(yield* queued).toEqual([]);
        expect(
          (yield* reads.ofRequest(received.request.id)).map(
            (each) => each.delivery.destination,
          ),
        ).toEqual(["billing"]);

        const again = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 1,
          targets: [billing, audit],
        });
        const replayed = yield* replays.replayRequest({
          id: received.request.id,
          targets: [billing, audit],
          expect: expectationOf(again).targets,
        });
        expect(attemptsBefore).toBe(2);
        expect(replayed.map((each) => each.destination)).toEqual([
          "billing",
          "audit",
        ]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "the write is made only over what the replay read: a delivery that moved between them, or one created since, stores nothing",
    () =>
      Effect.gen(function* () {
        const repository = yield* DeliveryRepository;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        const read = (yield* reads.get(billingId)).delivery;
        const now = yield* DateTime.now;
        // Another replay lands between this one's read and its write.
        yield* Effect.flatMap(Replays, (replays) => replays.replay(billingId));
        yield* TestClock.adjust("1 second");
        const stale = yield* repository.replay({
          reopened: [{ read, next: read.replayed(now) }],
          created: [],
          events: [],
        });
        const afterStale = (yield* reads.get(billingId)).delivery;
        const fresh = yield* repository.replay({
          reopened: [{ read: afterStale, next: afterStale.replayed(now) }],
          created: [],
          events: [],
        });
        // A second delivery to billing for the same request.
        const duplicate = yield* repository.replay({
          reopened: [],
          created: [read],
          events: [],
        });

        expect(stale).toBe(false);
        expect(DateTime.formatIso(afterStale.readyAt)).toBe(after("0 seconds"));
        expect(fresh).toBe(true);
        expect(duplicate).toBe(false);
        expect(
          (yield* reads.ofRequest(received.request.id)).map(
            (each) => each.delivery.id,
          ),
        ).toEqual([billingId]);
      }).pipe(Effect.provide(NoRetries)),
  );
});

describe("A replay goes only where a person could see it going", () => {
  /** What routing has now, as the host gives it with the policy. */
  const routed = (...destinations: ReadonlyArray<DeliveryTarget>) => ({
    enforced: [],
    destinations,
  });
  const billingMoved = { ...billing, url: "http://localhost:3000/second" };
  const billingOnListen = {
    ...billing,
    via: "listen",
  } satisfies DeliveryTarget;

  it.effect(
    "a delivery whose destination moved to dh listen, or left routing, is refused by delivery, by request and in bulk, and nothing is sent to its old address",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        yield* queued;

        const byDelivery = yield* replays
          .replay(billingId, undefined, { policy: routed(billingOnListen) })
          .pipe(Effect.flip);
        const removed = yield* replays
          .replay(billingId, undefined, { policy: routed(audit) })
          .pipe(Effect.flip);
        const byRequest = yield* replays
          .replayRequest({
            id: received.request.id,
            targets: [billingOnListen],
            policy: routed(billingOnListen),
          })
          .pipe(Effect.flip);
        const bulk = yield* replays.replayMatching(
          { status: "failed" },
          undefined,
          routed(billingOnListen),
        );
        const plan = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 5,
          targets: [billingOnListen],
          policy: routed(billingOnListen),
        });
        const deliveryPlan = yield* replays.planDelivery({
          id: billingId,
          routingVersion: 5,
          policy: routed(audit),
        });

        expect(byDelivery).toBeInstanceOf(DestinationMoved);
        expect(byDelivery).toMatchObject({
          destination: "billing",
          reason: "moved",
          via: "dispatch",
        });
        expect(removed).toMatchObject({ reason: "removed" });
        expect(byRequest).toBeInstanceOf(DestinationMoved);
        expect(bulk).toEqual({
          replayed: [],
          next: null,
          withheld: [],
          moved: [billingId],
        });
        expect(plan.refusal).toBe("moved");
        expect(deliveryPlan.refusal).toBe("removed");
        // Nothing reopened, nothing queued: no attempt at the old address.
        expect(yield* queued).toEqual([]);
        expect((yield* reads.get(billingId)).delivery.status).toBe("failed");
        for (const said of [byDelivery, removed, byRequest]) {
          expect(JSON.stringify(said)).not.toContain("localhost");
        }
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a destination given a new URL under the same name is said in the plan, without path or query; one confirmed from its last attempt alone is refused, the one confirmed with the plan is sent",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        yield* TestClock.setTime(start);
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        yield* queued;
        const secret = {
          ...billingMoved,
          url: "https://user:pw@hooks.example.com/second/tok_secret?key=k",
        };

        const plan = yield* replays.planDelivery({
          id: billingId,
          routingVersion: 6,
          policy: routed(secret),
        });
        const requestPlan = yield* replays.planRequest({
          id: received.request.id,
          routingVersion: 6,
          targets: [secret],
          policy: routed(secret),
        });
        const fromLast = yield* replays
          .replay(billingId, undefined, {
            policy: routed(secret),
            expect: { status: "failed", attemptCount: 1 },
            toLastAddress: true,
          })
          .pipe(Effect.flip);
        const sentAfterFromLast = yield* queued;
        const unchanged = yield* replays.planDelivery({
          id: billingId,
          routingVersion: 6,
          policy: routed(billing),
        });
        const confirmed = yield* replays.replay(billingId, undefined, {
          policy: routed(secret),
          expect: { status: "failed", attemptCount: 1 },
        });

        expect(plan).toMatchObject({
          routingVersion: 6,
          refusal: null,
          destination: "billing",
          via: "dispatch",
          origin: "https://hooks.example.com",
          addressChanged: true,
          delivery: { id: billingId, status: "failed", attemptCount: 1 },
        });
        expect(requestPlan.targets[0]?.addressChanged).toBe(true);
        expect(JSON.stringify([plan, requestPlan])).not.toContain("tok_secret");
        expect(JSON.stringify([plan, requestPlan])).not.toContain("second");
        expect(JSON.stringify([plan, requestPlan])).not.toContain("pw");
        expect(fromLast).toBeInstanceOf(ReplayStale);
        expect(fromLast).toMatchObject({ reason: "address" });
        expect(sentAfterFromLast).toEqual([]);
        expect(unchanged.addressChanged).toBe(false);
        expect(confirmed.status).toBe("pending");
        expect(yield* queued).toEqual([billingId]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a delivery from before sources were kept on deliveries is checked by its request's source: never verified, it is refused under enforcement",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const db = yield* Database;
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        yield* queued;
        // The row as one written before deliveries kept their source.
        yield* db
          .update(deliveriesTable)
          .set({ source: null })
          .where(eq(deliveriesTable.id, billingId));

        const refused = yield* replays
          .replay(billingId, undefined, {
            policy: { enforced: [received.request.source ?? ""] },
          })
          .pipe(Effect.flip);
        const bulk = yield* replays.replayMatching(
          { status: "failed" },
          undefined,
          { enforced: [received.request.source ?? ""] },
        );

        expect(received.request.source).not.toBeNull();
        expect(refused).toBeInstanceOf(RequestUnverified);
        expect(bulk.withheld).toEqual([billingId]);
        expect(yield* queued).toEqual([]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "destinations confirmed are matched one for one: the same one twice never stands for two",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const received = yield* receiveFor(billing);
        const [billingId] = received.deliveries as [DeliveryId];
        yield* attempt(billingId, serverError);
        yield* queued;
        const shown = {
          destination: "billing",
          delivery: {
            id: billingId,
            status: "failed" as const,
            attemptCount: 1,
          },
        };

        const twice = yield* replays
          .replayRequest({
            id: received.request.id,
            targets: [billing, audit],
            expect: [shown, shown],
          })
          .pipe(Effect.flip);

        expect(twice).toBeInstanceOf(ReplayStale);
        expect(twice).toMatchObject({ reason: "routing" });
        expect(yield* queued).toEqual([]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "a machine's delivery no machine took, given up at the hour, counts the attempt its lane does not draw, and is replayed confirmed with that count",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const sweep = yield* Sweep;
        const timelines = yield* Timelines;
        yield* TestClock.setTime(start);
        const received = yield* receiveFor(mine);
        const [mineId] = received.deliveries as [DeliveryId];
        yield* TestClock.setTime(
          start +
            Duration.toMillis(
              Duration.sum(maxWaitForMachine, Duration.minutes(1)),
            ),
        );
        const swept = yield* sweep.run;
        const timeline = yield* timelines.read(received.request.id);
        const [lane] = timeline.lanes;
        const plan = yield* replays.planDelivery({
          id: mineId,
          routingVersion: 1,
          policy: routed(mine),
        });
        // What the lane shows, as the dashboard sends it back.
        const replayed = yield* replays.replay(mineId, undefined, {
          policy: routed(mine),
          expect: { status: "failed", attemptCount: lane!.attemptCount! },
          toLastAddress: true,
        });

        expect(swept.givenUp).toEqual([mineId]);
        expect(lane).toMatchObject({ status: "failed", attempts: 0 });
        expect(lane!.attemptCount).toBe(1);
        expect(plan.delivery.attemptCount).toBe(1);
        expect(plan.via).toBe("listen");
        expect(replayed.status).toBe("pending");
      }).pipe(Effect.provide(TestLayer)),
  );
});
