/**
 * Replaying, as the object does it: a failed delivery replayed is one more
 * attempt of the same delivery; the failed ones replayed in bulk, the
 * largest batch (a hundred, more than one statement of the object's SQLite
 * can store, which `BunDatabase` refuses as workerd does) stored whole; and
 * a request routing sent nowhere given its delivery once routing connects
 * its source. Replays are asked for as the API asks, by `anyone` with
 * sign-in off. On the harness (`support/ObjectHarness.ts`).
 *
 * And what a replay must find first (`ReplayConditions.ts`): a capture
 * stored unchecked is not replayed once its source enforces verification,
 * a verified one still is, after its secret rolls too; and a replay
 * confirmed against what a person was shown sends nothing once routing or
 * a delivery has moved on, and exactly what was shown once it is read and
 * confirmed again.
 *
 * And where it goes: one delivery confirmed is held to the routing it was
 * shown under, as a request is; one whose destination moved to or from
 * `dh listen` is refused, whoever asks, rather than sent to the address it
 * had; and a machine's delivery no machine took is confirmed with the
 * attempt the environment counts, not the none its lane draws.
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { DestinationUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { expectationOf } from "@durablehooks/delivery/application/ReplayConditions";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { stripeSignature } from "./support/Signatures.ts";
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

/** A connection made one at a time, as `dh connect` asks for it. */
const connect = (
  source: string,
  destination: string,
  url: string,
  verify?: "standard-webhooks",
) => ({
  source: SourceName.make(source),
  destination: DestinationName.make(destination),
  url: DestinationUrl.make(url),
  ...(verify === undefined ? {} : { verify }),
  by: "anyone",
});

it.effect(
  "a capture stored unchecked before its source enforced verification is not replayed to a destination it never had, and nothing is sent",
  () =>
    Effect.gen(function* () {
      // The customer's case: POST /events/invoice before any routing is
      // stored unchecked, then `dh connect --source events --verify
      // standard-webhooks --destination app` with no secret set.
      const h = yield* ObjectHarness.make();
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const captured = yield* h.receive("/events/invoice", {
        headers: { "content-type": "application/json" },
        body: '{"type":"invoice.paid"}',
      });
      expect(captured.deliveries).toEqual([]);
      yield* h.client.connectDestination(
        connect("events", "app", urlOf("app"), "standard-webhooks"),
      );
      const fresh = yield* h.receive("/events/invoice", {
        headers: { "content-type": "application/json" },
      });
      expect(fresh.held).toBe(true);

      const refused = yield* Effect.flip(
        h.client.replayRequest(captured.request.id, null, "anyone"),
      );
      yield* h.drain;
      const after = yield* h.client.getRequest(captured.request.id);

      expect(refused._tag).toBe("RequestUnverified");
      expect(h.destinations.arrivals()).toEqual([]);
      expect(yield* h.client.requestDeliveries(captured.request.id)).toEqual(
        [],
      );
      // The evidence is as it came: still not checked, never trusted now.
      expect(after.verification).toBeNull();
    }),
);

it.effect(
  "a request verified when it arrived is still replayed under enforcement, after its source's secret has rolled; one failed under report is not, once the source enforces",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = "whsec_first_signing_secret_aaaa";
      const body = '{"id":"evt_1","type":"invoice.paid"}';
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: { as: "stripe", mode: "report" } } },
          destinations: { app: { url: urlOf("app") } },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      h.destinations.answer(urlOf("app"), Destinations.status(500));
      const setSecret = (secret: string) =>
        h.client.setSourceSecret({
          source: "stripe",
          secret: SigningSecret.make(secret),
          keepPreviousSeconds: 0,
          setBy: "anyone",
        });
      yield* setSecret(first);
      const now = Math.floor(
        DateTime.toEpochMillis(yield* DateTime.now) / 1000,
      );
      const signed = yield* h.receive("/stripe", {
        body,
        headers: {
          "content-type": "application/json",
          "stripe-signature": stripeSignature(first, now, body),
        },
      });
      const forged = yield* h.receive("/stripe", { body });
      const [signedId] = signed.deliveries;
      const [forgedId] = forged.deliveries;
      if (signedId === undefined || forgedId === undefined) {
        throw new Error("report delivers both");
      }
      yield* h.settled(signedId);
      yield* h.settled(forgedId);

      // Enforced now, with a new secret: the old signature checks no more.
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: { app: { url: urlOf("app") } },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      yield* setSecret("whsec_second_signing_secret_bbbb");
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const before = h.destinations.arrivals().length;
      const forgedSent = h.destinations.arrivalsOf(forgedId).length;

      const replayed = yield* h.client.replayDelivery(signedId, "anyone");
      const delivered = yield* h.settled(signedId);
      const refused = yield* Effect.flip(
        h.client.replayDelivery(forgedId, "anyone"),
      );
      const bulk = yield* h.client.replayDeliveries(
        { status: "failed" },
        "anyone",
      );
      yield* h.drain;

      expect(replayed.status).toBe("pending");
      expect(delivered.delivery.status).toBe("delivered");
      expect(refused._tag).toBe("RequestUnverified");
      expect(bulk).toEqual({
        replayed: [],
        next: null,
        withheld: [forgedId],
        moved: [],
      });
      expect(h.destinations.arrivals().length - before).toBe(1);
      expect(h.destinations.arrivalsOf(forgedId)).toHaveLength(forgedSent);
    }),
);

it.effect(
  "a request replay confirmed while showing one destination sends nothing once dh connects another; read and confirmed again, it goes to exactly those shown",
  () =>
    Effect.gen(function* () {
      // The customer's case: /store/refunds goes to analytics only. Replay
      // request is open when `dh connect` adds app.
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({ analytics: urlOf("analytics") }, "store"),
      );
      h.destinations.answer(urlOf("analytics"), Destinations.ok);
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const received = yield* h.receive("/store/refunds");
      const [analyticsId] = received.deliveries;
      if (analyticsId === undefined) throw new Error("no delivery");
      yield* h.settled(analyticsId);
      const shown = yield* h.client.replayPlan(received.request.id);
      expect(
        shown.targets.map((each) => [
          each.destination,
          each.origin,
          each.delivery?.status,
        ]),
      ).toEqual([["analytics", "https://analytics.example.com", "delivered"]]);

      yield* h.client.connectDestination(connect("store", "app", urlOf("app")));
      const before = h.destinations.arrivals().length;
      const stale = yield* Effect.flip(
        h.client.replayRequest(
          received.request.id,
          null,
          "anyone",
          expectationOf(shown),
        ),
      );
      yield* h.drain;

      expect(stale).toMatchObject({ _tag: "ReplayStale", reason: "routing" });
      expect(h.destinations.arrivals().length).toBe(before);
      expect(
        (yield* h.client.requestDeliveries(received.request.id)).map(
          (each) => each.delivery.destination,
        ),
      ).toEqual(["analytics"]);

      // Looked at again: analytics runs again, app gets its first.
      const again = yield* h.client.replayPlan(received.request.id);
      expect(
        again.targets.map((each) => [
          each.destination,
          each.delivery?.status ?? "first",
        ]),
      ).toEqual([
        ["analytics", "delivered"],
        ["app", "first"],
      ]);
      const replayed = yield* h.client.replayRequest(
        received.request.id,
        null,
        "anyone",
        expectationOf(again),
      );
      yield* Effect.forEach(replayed, (each) => h.settled(each.id));
      const hosts = h.destinations
        .arrivals()
        .slice(before)
        .map((arrival) => new URL(arrival.url).host)
        .sort();

      expect(hosts).toEqual(["analytics.example.com", "app.example.com"]);
    }),
);

it.effect(
  "a destination kept by name with a new URL since the plan was read is a change: nothing is sent to either URL",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.status(500));
      h.destinations.answer(urlOf("app", "/v2"), Destinations.ok);
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      yield* h.settled(deliveryId);
      const shown = yield* h.client.replayPlan(received.request.id);

      yield* h.client.applyRouting(routingTo({ app: urlOf("app", "/v2") }));
      const before = h.destinations.arrivals().length;
      const stale = yield* Effect.flip(
        h.client.replayRequest(
          received.request.id,
          null,
          "anyone",
          expectationOf(shown),
        ),
      );
      yield* h.drain;
      const after = yield* h.client.getDelivery(deliveryId);

      expect(stale).toMatchObject({ _tag: "ReplayStale", reason: "routing" });
      expect(h.destinations.arrivals().length).toBe(before);
      expect(after.delivery.status).toBe("failed");
    }),
);

it.effect(
  "a delivery replay confirmed as failed is refused once another tab or dh has replayed it, and sends nothing more; unconfirmed, as older clients ask, it is replayed",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.status(500));
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      const failed = yield* h.settled(deliveryId);
      const shownAs = {
        status: "failed" as const,
        attemptCount: failed.delivery.attemptCount,
      };

      // Recovered elsewhere while this page still shows it failed.
      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* h.client.replayDelivery(deliveryId, "anyone");
      const recovered = yield* h.settled(deliveryId);
      const sent = h.destinations.arrivalsOf(deliveryId).length;
      const stale = yield* Effect.flip(
        h.client.replayDelivery(deliveryId, "anyone", shownAs),
      );
      yield* h.drain;

      expect(recovered.delivery.status).toBe("delivered");
      expect(stale).toMatchObject({ _tag: "ReplayStale", reason: "delivery" });
      expect(h.destinations.arrivalsOf(deliveryId)).toHaveLength(sent);

      const unconfirmed = yield* h.client.replayDelivery(deliveryId, "anyone");
      expect(unconfirmed.status).toBe("pending");
    }),
);

it.effect(
  "a delivered delivery's replay confirmed while its destination was given a new URL under the same name is refused: nothing reaches either URL; read again, it is sent once to the new one",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const first = urlOf("analytics", "/analytics");
      const second = urlOf("analytics", "/second");
      yield* h.client.applyRouting(routingTo({ analytics: first }));
      h.destinations.answer(first, Destinations.status(204));
      h.destinations.answer(second, Destinations.ok);
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      const delivered = yield* h.settled(deliveryId);
      // The question is open: what it shows was read now.
      const shown = yield* h.client.deliveryReplayPlan(deliveryId);
      expect(shown).toMatchObject({
        refusal: null,
        origin: "https://analytics.example.com",
        addressChanged: false,
        delivery: { status: "delivered", attemptCount: 1 },
      });

      yield* h.client.applyRouting(routingTo({ analytics: second }));
      const before = h.destinations.arrivals().length;
      const stale = yield* Effect.flip(
        h.client.replayDelivery(deliveryId, "anyone", {
          status: "delivered",
          attemptCount: delivered.delivery.attemptCount,
          routingVersion: shown.routingVersion,
        }),
      );
      yield* h.drain;
      expect(stale).toMatchObject({ _tag: "ReplayStale", reason: "routing" });
      expect(h.destinations.arrivals().length).toBe(before);

      // Read again: it says another handler gets it, and only then is sent.
      const again = yield* h.client.deliveryReplayPlan(deliveryId);
      expect(again.addressChanged).toBe(true);
      expect(JSON.stringify(again)).not.toContain("/second");
      yield* h.client.replayDelivery(deliveryId, "anyone", {
        status: "delivered",
        attemptCount: delivered.delivery.attemptCount,
        routingVersion: again.routingVersion,
      });
      yield* h.settled(deliveryId);
      expect(h.destinations.arrivals().length).toBe(before + 1);
      expect(h.destinations.arrivals().at(-1)?.url).toBe(second);
    }),
);

it.effect(
  "a failed delivery sent at once from its last attempt is refused once its destination points elsewhere, and nothing is sent",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.status(500));
      h.destinations.answer(urlOf("app", "/v2"), Destinations.ok);
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      const failed = yield* h.settled(deliveryId);
      yield* h.client.applyRouting(routingTo({ app: urlOf("app", "/v2") }));
      const before = h.destinations.arrivals().length;

      const stale = yield* Effect.flip(
        h.client.replayDelivery(deliveryId, "anyone", {
          status: "failed",
          attemptCount: failed.delivery.attemptCount,
        }),
      );
      yield* h.drain;

      expect(stale).toMatchObject({ _tag: "ReplayStale", reason: "address" });
      expect(h.destinations.arrivals().length).toBe(before);
    }),
);

it.effect(
  "a delivery sent directly, its destination since moved to dh listen, is never replayed to its old URL: by request, by delivery, with or without a plan; a new webhook waits for a machine",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const old = urlOf("monitor", "/analytics");
      yield* h.client.applyRouting(routingTo({ monitor: old }));
      h.destinations.answer(old, Destinations.status(204));
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      yield* h.settled(deliveryId);
      yield* h.client.applyRouting(
        routingTo({
          monitor: { url: "http://localhost:3999/newphone", via: "listen" },
        }),
      );
      const before = h.destinations.arrivalsOf(deliveryId).length;

      const plan = yield* h.client.replayPlan(received.request.id);
      const deliveryPlan = yield* h.client.deliveryReplayPlan(deliveryId);
      const byRequest = yield* Effect.flip(
        h.client.replayRequest(received.request.id, null, "anyone"),
      );
      const confirmed = yield* Effect.flip(
        h.client.replayRequest(
          received.request.id,
          null,
          "anyone",
          expectationOf(plan),
        ),
      );
      const byDelivery = yield* Effect.flip(
        h.client.replayDelivery(deliveryId, "anyone"),
      );
      const fresh = yield* h.receive("/stripe");
      yield* h.drain;

      expect(plan.refusal).toBe("moved");
      expect(plan.targets[0]).toMatchObject({
        destination: "monitor",
        via: "listen",
        delivery: { via: "dispatch" },
      });
      expect(deliveryPlan.refusal).toBe("moved");
      for (const refused of [byRequest, confirmed, byDelivery]) {
        expect(refused).toMatchObject({
          _tag: "DestinationMoved",
          destination: "monitor",
          reason: "moved",
          via: "dispatch",
        });
        expect(JSON.stringify(refused)).not.toContain("/analytics");
      }
      expect(h.destinations.arrivalsOf(deliveryId)).toHaveLength(before);
      const [freshId] = fresh.deliveries;
      if (freshId === undefined) throw new Error("no fresh delivery");
      const waiting = yield* h.client.getDelivery(freshId);
      expect(waiting.delivery).toMatchObject({
        status: "pending",
        via: "listen",
      });
    }),
);

it.effect(
  "a machine's delivery no machine took, given up at the hour, shows no attempt on its lane but counts one: replayed confirmed with that count, it is not refused as stale",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({
          phone: { url: "http://localhost:3999/hooks", via: "listen" },
        }),
      );
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery");
      const givenUp = yield* h.settled(deliveryId);
      const timeline = yield* h.client.requestTimeline(received.request.id);
      const [lane] = timeline.lanes;
      if (lane === undefined) throw new Error("no lane");

      const replayed = yield* h.client.replayDelivery(deliveryId, "anyone", {
        status: lane.status,
        attemptCount: lane.attemptCount ?? lane.attempts,
      });

      expect(givenUp.delivery).toMatchObject({
        status: "failed",
        attemptCount: 1,
      });
      expect(lane).toMatchObject({
        status: "failed",
        attempts: 0,
        attemptCount: 1,
      });
      expect(replayed.status).toBe("pending");
    }),
);
