/**
 * The lists the dashboard and `dh` read, narrowed by source, state and
 * time, run for real against SQLite in memory.
 */
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { describe, expect } from "bun:test";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import {
  type AttemptOutcome,
  Responded,
  TimedOut,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { receiveInput, testLayerWith } from "./support.ts";

/**
 * Retries off: these tests are about lists, and want a failed attempt to
 * fail its delivery at once.
 */
const TestLayer = testLayerWith([]);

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

const answered = (status: number) =>
  new Responded({
    status,
    contentType: "text/plain",
    bodyExcerpt: new Uint8Array(),
  });

/** Receives one request from a source for the targets, a second apart. */
const receive = (source: string, ...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(
      receiveInput({ path: `/${source}`, source, targets }),
    );
    yield* TestClock.adjust("1 second");
    return received;
  });

const settle = (
  deliveryId: DeliveryId | undefined,
  outcome: AttemptOutcome,
  durationMillis = 42,
) =>
  Effect.gen(function* () {
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    const deliveries = yield* Deliveries;
    // As a dispatcher does: it reports only what it claimed.
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: job.claimId,
          startedAt: yield* DateTime.now,
          durationMillis,
          outcome,
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** The identifier of one of a received request's deliveries, as text. */
const nth = (
  received: { readonly deliveries: ReadonlyArray<DeliveryId> },
  index: number,
): string => received.deliveries[index] ?? "no such delivery";

describe("Lists on SQLite", () => {
  it.effect("a listed request says where its deliveries stand", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const routed = yield* receive("stripe", billing, audit);
      const unrouted = yield* receive("linear");
      yield* settle(routed.deliveries[0], answered(200));

      const before = yield* requests.list({ limit: 10 });
      yield* settle(routed.deliveries[1], answered(500));
      const after = yield* requests.list({ limit: 10 });

      const of = (page: typeof before, id: RequestId) =>
        page.items.find((item) => item.id === id)?.deliveries;
      expect(of(before, routed.request.id)).toEqual({
        pending: 1,
        delivered: 1,
        failed: 0,
        cancelled: 0,
      });
      expect(of(after, routed.request.id)).toEqual({
        pending: 0,
        delivered: 1,
        failed: 1,
        cancelled: 0,
      });
      expect(of(after, unrouted.request.id)).toEqual({
        pending: 0,
        delivered: 0,
        failed: 0,
        cancelled: 0,
      });
      expect(after.items.map((item) => item.source)).toEqual([
        "linear",
        "stripe",
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists the requests of one source", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const first = yield* receive("stripe");
      yield* receive("github");
      const third = yield* receive("stripe");

      const page = yield* requests.list({ limit: 10, source: "stripe" });

      expect(page.items.map((item) => item.id)).toEqual([
        third.request.id,
        first.request.id,
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists the requests by what became of their deliveries", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const delivered = yield* receive("stripe", billing);
      const failed = yield* receive("clerk", billing, audit);
      const waiting = yield* receive("github", billing);
      const unrouted = yield* receive("linear");
      yield* settle(delivered.deliveries[0], answered(204));
      yield* settle(failed.deliveries[0], answered(200));
      yield* settle(failed.deliveries[1], new TimedOut({ afterMillis: 5000 }));

      const ids = (deliveries: "failed" | "pending" | "none") =>
        Effect.map(requests.list({ limit: 10, deliveries }), (page) =>
          page.items.map((item) => item.id),
        );

      expect(yield* ids("failed")).toEqual([failed.request.id]);
      expect(yield* ids("pending")).toEqual([waiting.request.id]);
      expect(yield* ids("none")).toEqual([unrouted.request.id]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a state and a source narrow a list together", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const stripe = yield* receive("stripe", billing);
      const clerk = yield* receive("clerk", billing);
      yield* settle(stripe.deliveries[0], answered(500));
      yield* settle(clerk.deliveries[0], answered(500));

      const page = yield* requests.list({
        limit: 10,
        deliveries: "failed",
        source: "clerk",
      });

      expect(page.items.map((item) => item.id)).toEqual([clerk.request.id]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("pages a narrowed list without gaps or repeats", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const failing: Array<RequestId> = [];
      for (let index = 0; index < 5; index++) {
        // Two failed deliveries each: a request must still be listed once.
        const received = yield* receive("stripe", billing, audit);
        yield* settle(received.deliveries[0], answered(500));
        yield* settle(received.deliveries[1], answered(503));
        failing.push(received.request.id);
        yield* receive("github", billing);
      }
      const newestFirst = [...failing].reverse();

      const first = yield* requests.list({ limit: 2, deliveries: "failed" });
      const second = yield* requests.list({
        limit: 2,
        deliveries: "failed",
        before: first.next ?? undefined,
      });
      const third = yield* requests.list({
        limit: 2,
        deliveries: "failed",
        before: second.next ?? undefined,
      });

      expect(first.items.map((item) => item.id)).toEqual(
        newestFirst.slice(0, 2),
      );
      expect(second.items.map((item) => item.id)).toEqual(
        newestFirst.slice(2, 4),
      );
      expect(third.items.map((item) => item.id)).toEqual(newestFirst.slice(4));
      expect(third.next).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists only what arrived since a moment", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const reads = yield* DeliveryReads;
      yield* receive("stripe", billing);
      yield* TestClock.adjust("1 hour");
      const since = yield* DateTime.now;
      const recent = yield* receive("stripe", billing);

      const requestPage = yield* requests.list({ limit: 10, since });
      const deliveryPage = yield* reads.list({ limit: 10, since });

      expect(requestPage.items.map((item) => item.id)).toEqual([
        recent.request.id,
      ]);
      expect(deliveryPage.items.map((item): string => item.id)).toEqual([
        ...recent.deliveries,
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists deliveries by state and by destination", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      const first = yield* receive("stripe", billing, audit);
      const second = yield* receive("stripe", billing, audit);
      yield* settle(first.deliveries[0], answered(200));
      yield* settle(first.deliveries[1], answered(500));
      yield* settle(second.deliveries[1], answered(502));

      const ids = (query: {
        readonly status?: "pending" | "delivered" | "failed";
        readonly destination?: string;
      }) =>
        Effect.map(reads.list({ limit: 10, ...query }), (page) =>
          page.items.map((item): string => item.id),
        );

      expect(yield* ids({ status: "failed" })).toEqual([
        nth(second, 1),
        nth(first, 1),
      ]);
      expect(yield* ids({ status: "pending" })).toEqual([nth(second, 0)]);
      expect(yield* ids({ destination: "billing" })).toEqual([
        nth(second, 0),
        nth(first, 0),
      ]);
      expect(yield* ids({ status: "failed", destination: "billing" })).toEqual(
        [],
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "pages deliveries narrowed to one state without gaps or repeats",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const failed: Array<string> = [];
        for (let index = 0; index < 5; index++) {
          const received = yield* receive("stripe", billing, audit);
          // One failed and one still pending each: only the failed are listed.
          yield* settle(received.deliveries[0], answered(500));
          failed.push(nth(received, 0));
        }
        const newestFirst = [...failed].reverse();

        const page = (before: DeliveryId | null | undefined) =>
          reads.list({
            limit: 2,
            status: "failed",
            before: before ?? undefined,
          });
        const first = yield* page(undefined);
        const second = yield* page(first.next);
        const third = yield* page(second.next);
        const ids = (items: ReadonlyArray<{ readonly id: string }>) =>
          items.map((item) => item.id);

        expect(ids(first.items)).toEqual(newestFirst.slice(0, 2));
        expect(ids(second.items)).toEqual(newestFirst.slice(2, 4));
        expect(ids(third.items)).toEqual(newestFirst.slice(4));
        expect(third.next).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a settled delivery keeps what its last attempt found", () =>
    Effect.gen(function* () {
      const received = yield* receive("stripe", billing);

      const pending = yield* Effect.flatMap(DeliveryReads, (reads) =>
        reads.list({ limit: 1 }),
      );
      const settled = yield* settle(
        received.deliveries[0],
        new TimedOut({ afterMillis: 30_000 }),
        30_000,
      );

      expect(pending.items[0]?.attemptCount).toBe(0);
      expect(pending.items[0]?.lastOutcome).toBeNull();
      expect(pending.items[0]?.source).toBe("stripe");
      expect(settled.attemptCount).toBe(1);
      expect(settled.lastOutcome).toBe("TimedOut");
      expect(settled.lastDurationMillis).toBe(30_000);
      expect(settled.responseStatus).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("reads a request's deliveries with their attempts", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      const received = yield* receive("stripe", billing, audit);
      yield* receive("stripe", billing);
      yield* settle(received.deliveries[1], answered(204), 61);

      const owed = yield* reads.ofRequest(received.request.id);

      expect(owed.map((each): string => each.delivery.id)).toEqual([
        ...received.deliveries,
      ]);
      expect(owed.map((each) => each.delivery.destination)).toEqual([
        "billing",
        "audit",
      ]);
      expect(owed[0]?.attempts).toEqual([]);
      expect(
        owed[1]?.attempts.map((attempt) => attempt.durationMillis),
      ).toEqual([61]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request sent nowhere has no deliveries to read", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      const received = yield* receive("linear");

      expect(yield* reads.ofRequest(received.request.id)).toEqual([]);
      expect(
        yield* reads.ofRequest(
          RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );
});
