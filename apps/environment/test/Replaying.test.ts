/**
 * Replaying, as the object does it: a failed delivery replayed is one more
 * attempt of the same delivery; the failed ones replayed in bulk, the
 * largest batch (a hundred, more than one statement of the object's SQLite
 * can store, which `BunDatabase` refuses as workerd does) stored whole; and
 * a request routing sent nowhere given its delivery once routing connects
 * its source. Replays are asked for as the API asks, by `anyone` with
 * sign-in off. On the harness (`support/ObjectHarness.ts`).
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = RetrySchedule.defaultWaits.length + 1;

it.effect(
  "a failed delivery replayed once its destination answers is delivered, as one more attempt of the same delivery",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(500, { body: "still broken" }),
      );
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const failed = yield* h.settled(deliveryId);
      expect(failed.delivery.status).toBe("failed");

      h.destinations.answer(
        urlOf("app"),
        Destinations.status(200, { body: "fixed" }),
      );
      const replayed = yield* h.client.replayDelivery(deliveryId, "anyone");
      const delivered = yield* h.settled(deliveryId);

      expect(replayed.id).toBe(deliveryId);
      expect(replayed.status).toBe("pending");
      expect(delivered.delivery.status).toBe("delivered");
      expect(delivered.delivery.attemptCount).toBe(attemptsUntilFailed + 1);
      const numbers = Array.from(
        { length: attemptsUntilFailed + 1 },
        (_, n) => n + 1,
      );
      expect(delivered.attempts.map((attempt) => attempt.number)).toEqual(
        numbers,
      );
      expect(
        h.destinations
          .arrivalsOf(deliveryId)
          .map((request) => request.headers["x-durablehooks-attempt"]),
      ).toEqual(numbers.map(String));
    }),
);

it.effect(
  "the failed deliveries are replayed in bulk: the ids come back, and no cursor when none is left",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({ app: urlOf("app"), ok: urlOf("ok") }),
      );
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(500, { body: "still broken" }),
      );
      h.destinations.answer(urlOf("ok"), Destinations.ok);
      const first = yield* h.receive("/stripe");
      const second = yield* h.receive("/stripe");
      const all = [...first.deliveries, ...second.deliveries];
      const details = yield* Effect.forEach(all, h.settled);
      const failed = details
        .filter((detail) => detail.delivery.status === "failed")
        .map((detail) => detail.delivery.id);
      expect(failed).toHaveLength(2);

      h.destinations.answer(
        urlOf("app"),
        Destinations.status(200, { body: "fixed" }),
      );
      const batch = yield* h.client.replayDeliveries(
        { status: "failed", destination: "app" },
        "anyone",
      );
      const after = yield* Effect.forEach(batch.replayed, h.settled);

      expect([...batch.replayed].sort()).toEqual([...failed].sort());
      expect(batch.next).toBeNull();
      expect(after.map((detail) => detail.delivery.status)).toEqual([
        "delivered",
        "delivered",
      ]);
    }),
);

it.effect(
  "a request routing sent nowhere, replayed once routing connects its source, is given its delivery",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const received = yield* h.receive("/github");
      expect(received.deliveries).toEqual([]);
      const requestId = received.request.id;
      const nothing = yield* h.client.replayRequest(requestId, null, "anyone");

      yield* h.client.applyRouting(
        routing({
          destinations: { app: { url: urlOf("app") } },
          connections: [{ source: "github", destination: "app" }],
        }),
      );
      const replayed = yield* h.client.replayRequest(requestId, null, "anyone");
      const [created] = replayed;
      if (created === undefined) throw new Error("no delivery was created");
      const delivered = yield* h.settled(created.id);
      const sentNowhere = yield* h.client.listRequests({
        limit: 50,
        deliveries: "none",
      });

      expect(nothing).toEqual([]);
      expect(created.destination).toBe("app");
      expect(created.requestId).toBe(requestId);
      expect(delivered.delivery.status).toBe("delivered");
      expect(sentNowhere.items).toEqual([]);
    }),
);

it.effect(
  "the largest bulk replay, 100 failed deliveries in one call, is stored whole",
  () =>
    Effect.gen(function* () {
      // Nothing listens at any of them, and with no retries a delivery
      // fails at its one attempt. Twenty webhooks to five destinations
      // each: each stored in one statement, so the replay is the first
      // write of a hundred at once.
      const h = yield* ObjectHarness.make();
      const destinations = Object.fromEntries(
        Array.from({ length: 5 }, (_, index) => [
          `d${index}`,
          { url: urlOf(`d${index}`), retries: 0 },
        ]),
      );
      yield* h.client.applyRouting(routingTo(destinations));
      for (const { url } of Object.values(destinations)) {
        h.destinations.answer(url, Destinations.refused);
      }
      const received = yield* Effect.forEach(Array.from({ length: 20 }), () =>
        h.receive("/stripe"),
      );
      const all = received.flatMap((each) => each.deliveries);
      expect(all).toHaveLength(100);
      yield* h.drain;
      const pending = yield* h.client.listDeliveries({
        limit: 50,
        status: "pending",
      });
      expect(pending.items).toEqual([]);

      const batch = yield* h.client.replayDeliveries(
        { status: "failed" },
        "anyone",
      );

      // Only failed deliveries are replayed: so all hundred failed, and all
      // are reopened in the one call.
      expect([...batch.replayed].sort()).toEqual([...all].sort());
      expect(batch.next).toBeNull();
    }),
);

it.effect(
  "request replay replaces a former HTTP target's missing subscriber snapshot",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }, "github"));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const received = yield* h.receive("/github");
      const [id] = received.deliveries;
      if (!id) throw new Error("no delivery");
      yield* h.settled(id);
      const current = yield* h.client.applyRouting(
        routing({
          destinations: {
            app: { url: "https://actions.invalid/github/team/all" },
            "team.main": { url: urlOf("main"), events: ["github.notice"] },
          },
          connections: [{ source: "github", destination: "app" }],
        }),
      );
      yield* h.client.replayRequest(received.request.id, null, "anyone");
      const { delivery } = yield* h.client.getDelivery(id);
      expect(delivery.queuedVersion).toBe(current.version);
      expect(delivery.queuedSubscribers).toEqual(["team.main"]);
    }),
);

const native = "https://actions.invalid/github/team/all";
for (const [from, to] of [
  [native, urlOf("replacement")],
  [urlOf("original"), native],
  [native, "https://actions.invalid/github/team/issues"],
] as const) {
  it.effect(
    "queued incoming work keeps its action across an edit from " +
      from +
      " to " +
      to,
    () =>
      Effect.gen(function* () {
        const h = yield* ObjectHarness.make();
        const routes = (url: string) => routingTo({ app: url }, "github");
        yield* h.client.applyRouting(routes(from));
        const [id] = (yield* h.receive("/github")).deliveries;
        if (!id) throw new Error("missing delivery");
        const replayed = yield* h.receive("/github");
        yield* h.client.applyRouting(routes(to));
        yield* h.client.replayRequest(replayed.request.id, null, "anyone");
        const [replayId] = replayed.deliveries;
        if (!replayId) throw new Error("missing replay");
        const job = Option.getOrThrow(yield* h.client.claimDelivery(replayId));
        expect(job.url).toBe(to);
        expect(job.queuedVersion !== undefined).toBe(
          to.startsWith("https://actions.invalid/"),
        );
        expect(Option.getOrThrow(yield* h.client.claimDelivery(id)).url).toBe(
          from,
        );
        const fresh = yield* h.receive("/github");
        const [next] = fresh.deliveries;
        if (!next) throw new Error("missing new delivery");
        expect(Option.getOrThrow(yield* h.client.claimDelivery(next)).url).toBe(
          to,
        );
      }),
  );
}
