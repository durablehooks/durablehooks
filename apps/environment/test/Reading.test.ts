/**
 * What the dashboard reads of an environment, as the object answers it once
 * deliveries have settled: the requests list and its filters, a request's
 * deliveries, the deliveries list and its counts, and the activity's
 * figures, by source and by destination, with how each destination stands
 * now. On the harness (`support/ObjectHarness.ts`), the client every Worker
 * calls the object with, and the API passes these through as they are.
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

/** A page as the API asks for one when told no size. */
const limit = 50;

it.effect(
  "what the dashboard reads follows what was delivered: lists, a request's deliveries, and the counts",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // `crm` gives up after two retries, on the schedule's first two
      // waits, so everything settles inside the hour the activity reads.
      const crmAttempts = 3;
      yield* h.client.applyRouting(
        routingTo({
          app: urlOf("app"),
          crm: { url: urlOf("crm"), retries: crmAttempts - 1 },
        }),
      );
      h.destinations.answer(urlOf("app"), Destinations.ok);
      h.destinations.answer(urlOf("crm"), Destinations.status(500));
      const body = '{"type":"invoice.paid"}';

      const routed = yield* h.receive("/stripe/invoices", { body });
      const unrouted = yield* h.receive("/linear", { body });
      for (const deliveryId of routed.deliveries) {
        yield* h.settled(deliveryId);
      }

      const all = yield* h.client.listRequests({ limit });
      const failing = yield* h.client.listRequests({
        limit,
        deliveries: "failed",
      });
      const sentNowhere = yield* h.client.listRequests({
        limit,
        deliveries: "none",
      });
      const fromStripe = yield* h.client.listRequests({
        limit,
        source: "stripe",
        since: DateTime.makeUnsafe(0),
      });
      const owed = yield* h.client.requestDeliveries(
        all.items[1]?.id ?? all.items[0]!.id,
      );
      const failed = yield* h.client.listDeliveries({
        limit,
        status: "failed",
      });
      const toApp = yield* h.client.listDeliveries({
        limit,
        destination: "app",
      });
      const hour = yield* h.client.activity("1h");

      expect(all.items.map((item) => [String(item.id), item.source])).toEqual([
        [unrouted.request.id, "linear"],
        [routed.request.id, "stripe"],
      ]);
      expect(all.items.map((item) => item.deliveries)).toEqual([
        { pending: 0, delivered: 0, failed: 0, cancelled: 0 },
        { pending: 0, delivered: 1, failed: 1, cancelled: 0 },
      ]);
      expect(failing.items.map((item) => String(item.id))).toEqual([
        routed.request.id,
      ]);
      expect(sentNowhere.items.map((item) => String(item.id))).toEqual([
        unrouted.request.id,
      ]);
      expect(fromStripe.items.map((item) => String(item.id))).toEqual([
        routed.request.id,
      ]);
      expect(
        owed.map((each) => [
          each.delivery.destination,
          each.delivery.status,
          each.attempts.length,
          each.delivery.lastOutcome,
        ]),
      ).toEqual([
        ["app", "delivered", 1, "Responded"],
        ["crm", "failed", crmAttempts, "Responded"],
      ]);
      expect(failed.items.map((item) => item.destination)).toEqual(["crm"]);
      expect(toApp.items.map((item) => item.status)).toEqual(["delivered"]);
      expect(hour.received).toBe(2);
      expect(hour.delivered).toBe(1);
      expect(hour.failed).toBe(1);
      expect(hour.retried).toBe(crmAttempts - 1);
      expect(hour.pending).toBe(0);
      expect(hour.responseMillis).not.toBeNull();
      expect(hour.steps).toHaveLength(12);
      expect(hour.sources).toEqual([
        {
          source: "linear",
          received: 1,
          held: 0,
          delivered: 0,
          failed: 0,
          stillFailed: 0,
          retried: 0,
          pending: 0,
          retrying: 0,
        },
        {
          source: "stripe",
          received: 1,
          held: 0,
          delivered: 1,
          failed: 1,
          stillFailed: 1,
          retried: 2,
          pending: 0,
          retrying: 0,
        },
      ]);
      expect(
        hour.destinations.map(
          ({ destination, delivered, failed, retried }) => ({
            destination,
            delivered,
            failed,
            retried,
          }),
        ),
      ).toEqual([
        { destination: "crm", delivered: 0, failed: 1, retried: 2 },
        { destination: "app", delivered: 1, failed: 0, retried: 0 },
      ]);
      // How each stands now, read past the counts: nothing waits on either,
      // and what each last answered.
      expect(
        hour.destinations.map(
          ({ destination, pending, retrying, lastAttempt }) => [
            destination,
            pending,
            retrying,
            lastAttempt?.outcome,
            lastAttempt?.status,
          ],
        ),
      ).toEqual([
        ["crm", 0, 0, "Responded", 500],
        ["app", 0, 0, "Responded", 200],
      ]);
    }),
);

it.effect(
  "the count of failed deliveries is of those failed now: one once retries run out, none once it is replayed and delivered",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(500, { body: "still broken" }),
      );
      const failedNow = h.client.countDeliveries({ status: "failed" });

      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const settled = yield* h.settled(deliveryId);
      // Failed only once the schedule's every retry was used.
      expect(settled.delivery.attemptCount).toBe(
        RetrySchedule.defaultWaits.length + 1,
      );
      const failed = yield* failedNow;
      const toApp = yield* h.client.countDeliveries({
        status: "failed",
        destination: "app",
      });
      const toNowhere = yield* h.client.countDeliveries({
        status: "failed",
        destination: "nowhere",
      });

      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* h.client.replayDelivery(deliveryId, "anyone");
      yield* h.settled(deliveryId);
      const afterReplay = yield* failedNow;
      const delivered = yield* h.client.countDeliveries({
        status: "delivered",
      });

      expect(failed).toEqual({ count: 1, more: false });
      expect(toApp).toEqual({ count: 1, more: false });
      expect(toNowhere).toEqual({ count: 0, more: false });
      expect(afterReplay).toEqual({ count: 0, more: false });
      expect(delivered).toEqual({ count: 1, more: false });
    }),
);
