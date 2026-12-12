/**
 * A request's verdict in the delivery context, run for real against SQLite
 * in memory: stored with the request and read back whole, carried by the
 * change log's event, a held request given no delivery whatever it was
 * routed to and refused a replay, one failed in report mode delivered as
 * usual, and the list narrowed by verdict, alone and beside the other
 * narrowings.
 */
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { asc, eq } from "drizzle-orm";
import { DateTime, Effect, Ref, Option } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog, requests as requestsTable } from "../src/schema.ts";
import { receiveInput, TestQueue, testLayerWith } from "./support.ts";

/** Retries off: a failed attempt fails its delivery at once. */
const TestLayer = testLayerWith([]);

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;

/** A check as the object writes it: JSON this context does not read. */
const check = (verdict: "Verified" | "Failed") => ({
  steps: [{ _tag: "HeaderFound", header: "stripe-signature", passed: true }],
  verdict:
    verdict === "Verified"
      ? { _tag: "Verified", key: { lastFour: "1111", standing: "current" } }
      : { _tag: "Failed", reason: { _tag: "NoMatch", compared: "signature" } },
});

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: check("Verified"),
});

const failed = (mode: "enforce" | "report") =>
  new Verification({
    status: "failed",
    mode,
    reason: "NoMatch",
    scheme: "stripe",
    check: check("Failed"),
  });

/** Receives one request with a verdict, routed to billing, a second apart. */
const receive = (
  verification: Verification | null,
  source = "stripe",
  targets: ReadonlyArray<DeliveryTarget> = [billing],
) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(
      receiveInput({ path: `/${source}`, source, targets, verification }),
    );
    yield* TestClock.adjust("1 second");
    return received;
  });

const failDelivery = (deliveryId: DeliveryId | undefined) =>
  Effect.gen(function* () {
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    const deliveries = yield* Deliveries;
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    yield* deliveries.recordAttempt(
      {
        deliveryId,
        claimId: job.claimId,
        startedAt: yield* DateTime.now,
        durationMillis: 5,
        outcome: new Responded({
          status: 500,
          contentType: "text/plain",
          bodyExcerpt: new Uint8Array(),
        }),
      },
      "dispatch",
    );
  });

describe("Verdicts on SQLite", () => {
  it.effect("a verdict is stored with its request and read back whole", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const { request } = yield* receive(failed("report"));

      const stored = yield* requests.get(request.id);
      const listed = yield* requests.list({ limit: 10 });

      expect(stored.verification).toEqual(failed("report"));
      expect(stored.verification?.check).toEqual(check("Failed"));
      expect(stored.test).toBe(false);
      expect(stored.held).toBe(false);
      expect(listed.items[0]?.verification).toEqual(failed("report"));
      expect(request.verification).toEqual(failed("report"));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request whose source does not verify has no verdict", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const { request } = yield* receive(null);
      const db = yield* Database;

      const stored = yield* requests.get(request.id);
      const [row] = yield* db
        .select({
          verification: requestsTable.verification,
          mode: requestsTable.verificationMode,
          detail: requestsTable.verificationDetail,
          test: requestsTable.test,
        })
        .from(requestsTable)
        .where(eq(requestsTable.id, request.id));

      expect(stored.verification).toBeNull();
      expect(stored.held).toBe(false);
      expect(row).toEqual({
        verification: null,
        mode: null,
        detail: null,
        test: false,
      });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a held request is stored and given no delivery, whatever it was routed to, and nothing is queued",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const queue = yield* TestQueue;

        const received = yield* receive(failed("enforce"));
        const counts = (yield* requests.list({ limit: 10 })).items[0]
          ?.deliveries;

        expect(received.held).toBe(true);
        expect(received.deliveries).toEqual([]);
        expect(counts).toEqual({
          pending: 0,
          delivered: 0,
          failed: 0,
          cancelled: 0,
        });
        expect(yield* Ref.get(queue.messages)).toEqual([]);
        expect((yield* requests.get(received.request.id)).held).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "one that failed in report mode, and one verified, are delivered as usual",
    () =>
      Effect.gen(function* () {
        const queue = yield* TestQueue;

        const reported = yield* receive(failed("report"));
        const passed = yield* receive(verified);

        expect(reported.held).toBe(false);
        expect(reported.deliveries).toHaveLength(1);
        expect(passed.deliveries).toHaveLength(1);
        expect(yield* Ref.get(queue.messages)).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the change log's event carries the verdict, so a watcher can say it",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        yield* receive(failed("enforce"));
        yield* receive(null);

        const rows = yield* db
          .select({ kind: changeLog.kind, payload: changeLog.payload })
          .from(changeLog)
          .orderBy(asc(changeLog.seq));

        // The held one is given no delivery; the other one is.
        expect(rows.map((row) => row.kind)).toEqual([
          "RequestReceived",
          "RequestReceived",
          "DeliveryCreated",
        ]);
        expect(rows[0]?.payload).toMatchObject({
          verification: {
            status: "failed",
            mode: "enforce",
            reason: "NoMatch",
            scheme: "stripe",
            check: check("Failed"),
          },
          test: false,
        });
        expect(rows[1]?.payload).toMatchObject({
          verification: null,
          test: false,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a held request is refused a replay: nothing is delivered round the check",
    () =>
      Effect.gen(function* () {
        const replays = yield* Replays;
        const { request } = yield* receive(failed("enforce"));

        const refused = yield* replays
          .replayRequest({ id: request.id, targets: [billing] })
          .pipe(Effect.flip);
        const reported = yield* receive(failed("report"));
        const replayed = yield* replays.replayRequest({
          id: reported.request.id,
          targets: [billing],
        });

        expect(refused).toMatchObject({ _tag: "RequestHeld", id: request.id });
        expect(replayed).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists the requests of each verdict, and those not checked", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const held = yield* receive(failed("enforce"));
      const reported = yield* receive(failed("report"));
      const passed = yield* receive(verified);
      const unchecked = yield* receive(null);

      const ids = (verification: "verified" | "failed" | "none") =>
        Effect.map(requests.list({ limit: 10, verification }), (page) =>
          page.items.map((item) => item.id),
        );

      expect(yield* ids("failed")).toEqual([
        reported.request.id,
        held.request.id,
      ]);
      expect(yield* ids("verified")).toEqual([passed.request.id]);
      expect(yield* ids("none")).toEqual([unchecked.request.id]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "narrowed by verdict beside source, deliveries and paging, a page is still full",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const held = yield* receive(failed("enforce"));
        const unrouted = yield* receive(null, "stripe", []);
        const reportedFailing = yield* receive(failed("report"));
        const verifiedFailing = yield* receive(verified);
        const reportedFailingToo = yield* receive(failed("report"));
        yield* receive(failed("report"), "github");
        for (const received of [
          reportedFailing,
          verifiedFailing,
          reportedFailingToo,
        ]) {
          yield* failDelivery(received.deliveries[0]);
        }

        const page = (query: Parameters<typeof requests.list>[0]) =>
          Effect.map(requests.list(query), (found) => ({
            ids: found.items.map((item) => item.id),
            next: found.next,
          }));

        // A request with no delivery: held, or sent nowhere.
        expect(yield* page({ limit: 10, deliveries: "none" })).toEqual({
          ids: [unrouted.request.id, held.request.id],
          next: null,
        });
        // Held only.
        expect(
          yield* page({
            limit: 10,
            deliveries: "none",
            verification: "failed",
          }),
        ).toEqual({ ids: [held.request.id], next: null });
        // Failed deliveries of requests that failed verification, a page
        // of one at a time: each page is full, and the next follows on.
        const first = yield* page({
          limit: 1,
          deliveries: "failed",
          verification: "failed",
          source: "stripe",
        });
        expect(first.ids).toEqual([reportedFailingToo.request.id]);
        const second = yield* page({
          limit: 1,
          deliveries: "failed",
          verification: "failed",
          source: "stripe",
          before: first.ids[0],
        });
        expect(second).toEqual({
          ids: [reportedFailing.request.id],
          next: null,
        });
        expect(
          yield* page({
            limit: 10,
            deliveries: "failed",
            verification: "verified",
          }),
        ).toEqual({ ids: [verifiedFailing.request.id], next: null });
      }).pipe(Effect.provide(TestLayer)),
  );
});
