/**
 * Delivering, as the object decides it: a delivery per destination, each
 * failing or succeeding on its own; retries on the schedule's own waits,
 * moved through on the test clock, a destination's `retries` and a
 * `Retry-After` deciding when and whether; a destination sent `via:
 * "listen"` left for a machine; a source routed nowhere stored and sent
 * nowhere; a destination given a new URL reached by a delivery waiting for
 * its retry; and a source routed to more destinations than one statement
 * of the object's SQLite can store (`BunDatabase` refuses past the same
 * hundred values workerd does).
 *
 * On the harness (`support/ObjectHarness.ts`): the real core, its client,
 * the dispatcher's handling of a message and the sender, with destinations
 * that answer as each test says. That a webhook reaches a real server
 * byte for byte is the integration layer's (`test/integration/deliver.test.ts`).
 */
import { expect } from "bun:test";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Latch, Option } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = RetrySchedule.defaultWaits.length + 1;

/** When an attempt ended. */
const endOf = (attempt: {
  readonly startedAt: DateTime.Utc;
  readonly durationMillis: number;
}) => DateTime.toEpochMillis(attempt.startedAt) + attempt.durationMillis;

it.effect(
  "each destination gets its own delivery, and one failing does not fail the others",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({
          app: urlOf("app"),
          broken: urlOf("broken"),
          gone: urlOf("gone"),
        }),
      );
      h.destinations.answer(urlOf("app"), Destinations.ok);
      h.destinations.answer(
        urlOf("broken"),
        Destinations.status(500, { body: "not today" }),
      );
      // Nothing listens at `gone`.
      h.destinations.answer(urlOf("gone"), Destinations.refused);

      const received = yield* h.receive("/stripe");
      const details = yield* Effect.forEach(received.deliveries, h.settled);
      const byDestination = Object.fromEntries(
        details.map((detail) => [detail.delivery.destination, detail]),
      );

      expect(received.deliveries).toHaveLength(3);
      expect(byDestination["app"]?.delivery.status).toBe("delivered");
      expect(byDestination["app"]?.attempts).toHaveLength(1);
      expect(byDestination["broken"]?.delivery.status).toBe("failed");
      expect(byDestination["broken"]?.delivery.responseStatus).toBe(500);
      expect(byDestination["broken"]?.delivery.attemptCount).toBe(
        attemptsUntilFailed,
      );
      expect(
        byDestination["broken"]?.attempts.map((attempt) => attempt.number),
      ).toEqual(Array.from({ length: attemptsUntilFailed }, (_, n) => n + 1));
      expect(byDestination["gone"]?.delivery.status).toBe("failed");
      expect(
        byDestination["gone"]?.attempts.map((attempt) => attempt.outcome._tag),
      ).toEqual(
        Array.from({ length: attemptsUntilFailed }, () => "Unreachable"),
      );
      // Each attempt reached the destination, numbered.
      const brokenId = byDestination["broken"]?.delivery.id ?? "";
      expect(
        h.destinations
          .arrivalsOf(brokenId)
          .map((request) => request.headers["x-durablehooks-attempt"]),
      ).toEqual(
        Array.from({ length: attemptsUntilFailed }, (_, n) => String(n + 1)),
      );
      // Tried again after each of the schedule's waits, lengthened by no
      // more than its jitter.
      const attempts = byDestination["broken"]?.attempts ?? [];
      RetrySchedule.defaultWaits.forEach((wait, index) => {
        const before = attempts[index];
        const after = attempts[index + 1];
        if (before === undefined || after === undefined) throw new Error();
        const waited = DateTime.toEpochMillis(after.startedAt) - endOf(before);
        expect(waited).toBeGreaterThanOrEqual(Duration.toMillis(wait));
        expect(waited).toBeLessThanOrEqual(
          Duration.toMillis(wait) * (1 + RetrySchedule.maxJitter),
        );
      });
    }),
);

it.effect(
  "a destination's own retries, and its Retry-After, decide when and whether it is tried again",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routing({
          destinations: {
            busy: { url: urlOf("busy") },
            once: { url: urlOf("once"), retries: 0 },
          },
          connections: [
            { source: "stripe", destination: "busy" },
            { source: "stripe", destination: "once" },
          ],
        }),
      );
      // Asks each delivery's first attempt to come back in an hour, far
      // longer than the schedule's first wait, and answers every other.
      const askedOnce = new Set<string>();
      h.destinations.answer(urlOf("busy"), (arrival) => {
        const id = arrival.headers["x-durablehooks-delivery-id"] ?? "";
        if (askedOnce.has(id)) return Destinations.ok;
        askedOnce.add(id);
        return Destinations.status(503, { headers: { "retry-after": "3600" } });
      });
      h.destinations.answer(urlOf("once"), Destinations.status(500));

      const received = yield* h.receive("/stripe");
      const details = yield* Effect.forEach(received.deliveries, h.settled);
      const byDestination = Object.fromEntries(
        details.map((detail) => [detail.delivery.destination, detail]),
      );

      // No retries: failed at its first failed attempt.
      expect(byDestination["once"]?.delivery.status).toBe("failed");
      expect(byDestination["once"]?.attempts).toHaveLength(1);

      // Tried again no sooner than its answer asked, an hour, though the
      // schedule's wait is 30 seconds.
      const busy = byDestination["busy"];
      expect(busy?.delivery.status).toBe("delivered");
      expect(busy?.attempts).toHaveLength(2);
      const [first, second] = busy?.attempts ?? [];
      if (first === undefined || second === undefined) throw new Error();
      expect(
        DateTime.toEpochMillis(second.startedAt) - endOf(first),
      ).toBeGreaterThanOrEqual(3_600_000);
    }),
);

it.effect(
  "a destination that fails once and then answers is delivered on its retry",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      // Fails each delivery's first attempt, and answers every other.
      const refusedOnce = new Set<string>();
      h.destinations.answer(urlOf("app"), (arrival) => {
        const id = arrival.headers["x-durablehooks-delivery-id"] ?? "";
        if (refusedOnce.has(id)) return Destinations.ok;
        refusedOnce.add(id);
        return Destinations.status(503, { body: "try again" });
      });

      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const detail = yield* h.settled(deliveryId);

      expect(detail.delivery.status).toBe("delivered");
      expect(detail.delivery.attemptCount).toBe(2);
      expect(detail.delivery.retries).toBe(1);
      expect(
        detail.attempts.map((attempt) => [
          attempt.number,
          attempt.outcome._tag === "Responded" ? attempt.outcome.status : null,
          attempt.url,
        ]),
      ).toEqual([
        [1, 503, detail.delivery.url],
        [2, 200, detail.delivery.url],
      ]);
      expect(
        h.destinations
          .arrivalsOf(deliveryId)
          .map((request) => request.headers["x-durablehooks-attempt"]),
      ).toEqual(["1", "2"]);
    }),
);

it.effect(
  "a destination sent via listen is stored and waits, and is never sent from the cloud",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({
          app: urlOf("app"),
          mine: { url: urlOf("mine"), via: "listen" },
        }),
      );
      h.destinations.answer(urlOf("app"), Destinations.ok);
      h.destinations.answer(urlOf("mine"), Destinations.ok);

      const received = yield* h.receive("/stripe");
      const [appId, mineId] = received.deliveries;
      if (appId === undefined || mineId === undefined) {
        throw new Error("a delivery was not created");
      }
      const app = yield* h.settled(appId);
      const mine = yield* h.client.getDelivery(mineId);

      expect(app.delivery.status).toBe("delivered");
      expect(app.delivery.via).toBe("dispatch");
      expect(mine.delivery.status).toBe("pending");
      expect(mine.delivery.via).toBe("listen");
      expect(mine.attempts).toEqual([]);
      // The dispatcher's delivery has been sent, so a message for the other
      // would have been taken by now if one had been queued: none was.
      expect(
        h.sent().dispatch.filter((message) => message.deliveryId === mineId),
      ).toEqual([]);
      expect(h.destinations.arrivalsOf(mineId)).toEqual([]);
      expect(
        h.destinations
          .arrivals()
          .filter((request) => request.url === urlOf("mine")),
      ).toEqual([]);
    }),
);

it.effect(
  "a webhook from a source with no connection is stored and sent nowhere",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);

      const received = yield* h.receive("/github");
      yield* h.drain;
      const requests = yield* h.client.listRequests({ limit: 50 });
      const deliveries = yield* h.client.listDeliveries({ limit: 50 });

      expect(received.deliveries).toEqual([]);
      expect(requests.items.map((item) => String(item.id))).toEqual([
        received.request.id,
      ]);
      expect(deliveries.items).toEqual([]);
      expect(h.destinations.arrivals()).toEqual([]);
    }),
);

it.effect(
  "a destination given a new URL reaches a delivery waiting for its retry, and the attempt says where it went",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = urlOf("app", "/held");
      const moved = urlOf("app", "/moved");
      yield* h.client.applyRouting(routingTo({ app: first }));
      // Keeps the first attempt waiting until the test lets it fail.
      const release = yield* Latch.make(false);
      h.destinations.answer(
        first,
        Destinations.held(
          release,
          Destinations.status(503, { body: "moved away" }),
        ),
      );
      h.destinations.answer(moved, Destinations.ok);

      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");

      // The first attempt is at the destination, and fails only once routing
      // has moved it, so its retry is handed out after the change.
      yield* h.drain;
      expect(h.destinations.arrivalsOf(deliveryId)).toHaveLength(1);
      yield* h.client.applyRouting(routingTo({ app: moved }));
      yield* release.open;
      const detail = yield* h.settled(deliveryId);

      expect(detail.delivery.status).toBe("delivered");
      expect(detail.delivery.url).toBe(moved);
      expect(detail.attempts.map((attempt) => attempt.url)).toEqual([
        first,
        moved,
      ]);
    }),
);

/**
 * `count` destinations, `d0` to `d<count - 1>`, each at a URL of its own.
 * A Durable Object's SQLite binds at most 100 values a statement, and a
 * delivery's row alone is 19: these are more than one statement can store.
 */
const many = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `d${index}`,
      urlOf(`d${index}`),
    ]),
  );

it.effect(
  "a source routed to 25 destinations is stored with a delivery to each, and each is delivered",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const destinations = many(25);
      yield* h.client.applyRouting(routingTo(destinations));
      for (const url of Object.values(destinations)) {
        h.destinations.answer(url, Destinations.ok);
      }

      const received = yield* h.receive("/stripe");
      const details = yield* Effect.forEach(received.deliveries, h.settled);

      expect(received.deliveries).toHaveLength(25);
      expect(
        details.map((detail) => detail.delivery.destination).sort(),
      ).toEqual(Object.keys(destinations).sort());
      expect(details.map((detail) => detail.delivery.status)).toEqual(
        Array.from({ length: 25 }, () => "delivered"),
      );
    }),
);

it.effect(
  "an old dispatcher cannot take a new job or report over the current sender",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      const received = yield* h.receive("/stripe");
      const deliveryId = received.deliveries[0]!;
      expect(yield* h.object.claimDelivery(deliveryId)).toBeNull();
      const job = Option.getOrThrow(yield* h.client.claimDelivery(deliveryId));
      expect(job.claimId).toBeDefined();
      expect(JSON.stringify(job.headers)).not.toContain(job.claimId!);
      expect(
        JSON.stringify(yield* h.client.getDelivery(deliveryId)),
      ).not.toContain(job.claimId!);
      const report = {
        deliveryId,
        startedAt: yield* DateTime.now,
        durationMillis: 7,
        outcome: new Responded({
          status: 200,
          contentType: null,
          bodyExcerpt: new Uint8Array(),
        }),
      };
      expect((yield* h.client.recordAttempt(report)).attemptCount).toBe(0);
      const current = { ...report, claimId: job.claimId };
      expect((yield* h.client.recordAttempt(current)).status).toBe("delivered");
      yield* h.client.replayDelivery(deliveryId, "anyone");
      const replay = Option.getOrThrow(
        yield* h.client.claimDelivery(deliveryId),
      );
      expect((yield* h.client.recordAttempt(current)).status).toBe("pending");
      expect(
        (yield* h.client.recordAttempt({ ...report, claimId: replay.claimId }))
          .attemptCount,
      ).toBe(2);
    }),
);
