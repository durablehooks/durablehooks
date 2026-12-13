/**
 * Every delivery is signed as it is handed out (docs/signatures.md), and
 * here what arrived is checked as a receiver checks it, with `node:crypto`
 * (`support/Signatures.ts`): ours under `webhook-*` against the secret the
 * object reveals, a retry's and a replay's with the same id and a time of
 * their own (the test clock moves between them, so each is later); both
 * secrets' while one is rolled. A source verified as Stripe is delivered
 * with a Stripe signature made fresh at each attempt; a GitHub one's
 * header as sent; one that failed in report mode as sent, and said to; and
 * a sender's own `webhook-signature` that is not Standard Webhooks goes as
 * sent, with none of ours. On the harness (`support/ObjectHarness.ts`).
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { createHmac } from "node:crypto";
import { DateTime, Effect, Redacted } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";
import {
  signaturesIn,
  standardVerifies,
  stripeSignature,
  stripeVerifies,
} from "./support/Signatures.ts";

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = RetrySchedule.defaultWaits.length + 1;

/** Our secret for `app`, as the API reveals it. */
const revealed = (h: ObjectHarness.ObjectHarness) =>
  Effect.map(h.client.revealDestinationSecret("app", "anyone"), (shown) =>
    Redacted.value(shown.secret),
  );

const unixSeconds = Effect.map(DateTime.now, (now) =>
  Math.floor(DateTime.toEpochMillis(now) / 1000),
);

/** Fails each delivery's first attempt, and answers every other. */
const flaky = (): Destinations.Answer => {
  const refusedOnce = new Set<string>();
  return (arrival) => {
    const id = arrival.headers["x-durablehooks-delivery-id"] ?? "";
    if (refusedOnce.has(id)) return Destinations.ok;
    refusedOnce.add(id);
    return Destinations.status(503, { body: "try again" });
  };
};

it.effect(
  "a delivery carries our signature, which verifies with the secret the API reveals, and its retry the same id",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), flaky());
      const received = yield* h.receive("/stripe", { body: '{"n":1}' });
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      const detail = yield* h.settled(deliveryId);
      expect(detail.delivery.status).toBe("delivered");
      const secret = yield* revealed(h);

      const [first, retry] = h.destinations.arrivalsOf(deliveryId);
      if (first === undefined || retry === undefined) {
        throw new Error("the delivery did not arrive twice");
      }
      for (const request of [first, retry]) {
        expect(request.headers["webhook-id"]).toBe(deliveryId);
        expect(signaturesIn(request.headers["webhook-signature"])).toHaveLength(
          1,
        );
        expect(standardVerifies(request, secret)).toBe(true);
      }
      // Signed as it is sent: the retry, the schedule's first wait later,
      // at a later time than the first.
      expect(Number(retry.headers["webhook-timestamp"])).toBeGreaterThan(
        Number(first.headers["webhook-timestamp"]),
      );
    }),
);

it.effect(
  "a replayed delivery is signed again, under the same id, at the time of the replay",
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
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("failed");

      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* h.advance("1 hour");
      const replayedAt = yield* unixSeconds;
      yield* h.client.replayDelivery(deliveryId, "anyone");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("delivered");
      const secret = yield* revealed(h);

      const arrivals = h.destinations.arrivalsOf(deliveryId);
      const last = arrivals.at(-2);
      const replayed = arrivals.at(-1);
      if (last === undefined || replayed === undefined) {
        throw new Error("the delivery did not arrive");
      }
      expect(replayed.headers["x-durablehooks-attempt"]).toBe(
        String(attemptsUntilFailed + 1),
      );
      expect(replayed.headers["webhook-id"]).toBe(deliveryId);
      expect(standardVerifies(replayed, secret)).toBe(true);
      // Signed as it is sent: at the replay, after the last attempt before it.
      expect(Number(replayed.headers["webhook-timestamp"])).toBe(replayedAt);
      expect(Number(replayed.headers["webhook-timestamp"])).toBeGreaterThan(
        Number(last.headers["webhook-timestamp"]),
      );
    }),
);

it.effect(
  "after a roll with an overlap, a delivery carries two signatures, and each secret verifies one",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const old = yield* revealed(h);
      const rolled = yield* h.client.rollDestinationSecret({
        destination: "app",
        keepPreviousSeconds: 3_600,
        setBy: "anyone",
      });
      const current = Redacted.value(rolled.secret);

      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("delivered");

      const [arrived] = h.destinations.arrivalsOf(deliveryId);
      if (arrived === undefined) throw new Error("the delivery did not arrive");
      const [newer, older] = signaturesIn(arrived.headers["webhook-signature"]);
      expect([newer, older].every((entry) => entry !== undefined)).toBe(true);
      expect(standardVerifies(arrived, current)).toBe(true);
      expect(standardVerifies(arrived, old)).toBe(true);
      // Each verifies one of them: the current first.
      expect(
        standardVerifies(
          {
            ...arrived,
            headers: { ...arrived.headers, "webhook-signature": newer ?? "" },
          },
          current,
        ),
      ).toBe(true);
      expect(
        standardVerifies(
          {
            ...arrived,
            headers: { ...arrived.headers, "webhook-signature": older ?? "" },
          },
          old,
        ),
      ).toBe(true);
    }),
);

const stripeSecret = "whsec_stripe_endpoint_secret_for_deliver";
const githubSecret = "a-github-secret-for-deliver";

/**
 * Routing in which `stripe` verifies as Stripe, `report` as Stripe in
 * report mode and `github` as GitHub, each going to `app`.
 */
const verifying = routing({
  sources: {
    stripe: { verify: "stripe" },
    report: { verify: { as: "stripe", mode: "report" } },
    github: { verify: "github" },
  },
  destinations: { app: { url: urlOf("app") } },
  connections: ["stripe", "report", "github"].map((source) => ({
    source,
    destination: "app",
  })),
});

const setSecret = (
  h: ObjectHarness.ObjectHarness,
  source: string,
  secret: string,
) =>
  h.client.setSourceSecret({
    source,
    secret: SigningSecret.make(secret),
    keepPreviousSeconds: 0,
    setBy: "anyone",
  });

it.effect(
  "a webhook verified as Stripe arrives with a Stripe signature made at each attempt, which Stripe's check accepts",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(verifying);
      h.destinations.answer(urlOf("app"), flaky());
      yield* setSecret(h, "stripe", stripeSecret);
      const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';
      // Signed two minutes ago: inside the tolerance, and stale by then.
      const signedAt = (yield* unixSeconds) - 120;
      const sent = stripeSignature(stripeSecret, signedAt, body);

      const received = yield* h.receive("/stripe", {
        body,
        headers: {
          "content-type": "application/json",
          "stripe-signature": sent,
        },
      });
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("delivered");
      const ours = yield* revealed(h);

      const arrivals = h.destinations.arrivalsOf(deliveryId);
      expect(arrivals).toHaveLength(2);
      // Made fresh: after the stale one sent, and each at its own
      // hand-out, later than the last.
      let previous = signedAt;
      for (const arrived of arrivals) {
        const stripe = stripeVerifies(arrived, stripeSecret);
        expect(stripe.matches).toBe(true);
        expect(stripe.t).toBe(
          Math.floor(DateTime.toEpochMillis(arrived.at) / 1000),
        );
        expect(stripe.t).toBeGreaterThan(previous);
        previous = stripe.t;
        expect(arrived.headers["stripe-signature"]).not.toBe(sent);
        expect(arrived.headers["x-durablehooks-verified"]).toBe("true");
        expect(standardVerifies(arrived, ours)).toBe(true);
      }
    }),
);

it.effect(
  "a webhook verified as GitHub arrives with its header as sent, and a report-mode one that failed as sent, marked failed",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(verifying);
      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* setSecret(h, "github", githubSecret);
      yield* setSecret(h, "report", stripeSecret);
      const body = '{"action":"opened"}';
      const github = `sha256=${createHmac("sha256", githubSecret).update(body).digest("hex")}`;
      const forged = `t=${yield* unixSeconds},v1=${"0".repeat(64)}`;

      const fromGithub = yield* h.receive("/github", {
        body,
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": github,
        },
      });
      const fromReport = yield* h.receive("/report", {
        body,
        headers: {
          "content-type": "application/json",
          "stripe-signature": forged,
        },
      });
      const [githubId] = fromGithub.deliveries;
      const [reportId] = fromReport.deliveries;
      if (githubId === undefined || reportId === undefined) {
        throw new Error("a delivery was not created");
      }
      yield* h.settled(githubId);
      yield* h.settled(reportId);
      const ours = yield* revealed(h);

      const [githubArrived] = h.destinations.arrivalsOf(githubId);
      const [reportArrived] = h.destinations.arrivalsOf(reportId);
      if (githubArrived === undefined || reportArrived === undefined) {
        throw new Error("a delivery did not arrive");
      }
      expect(githubArrived.headers["x-hub-signature-256"]).toBe(github);
      expect(githubArrived.headers["x-durablehooks-verified"]).toBe("true");
      expect(reportArrived.headers["stripe-signature"]).toBe(forged);
      expect(reportArrived.headers["x-durablehooks-verified"]).toBe("false");
      for (const arrived of [githubArrived, reportArrived]) {
        expect(standardVerifies(arrived, ours)).toBe(true);
      }
    }),
);

it.effect(
  "a sender's own webhook-signature that is not Standard Webhooks arrives byte for byte, with none of ours",
  () =>
    Effect.gen(function* () {
      // A source with no `sources` at all: nothing set up.
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const body = '{"event":"order.paid"}';
      const theirs = createHmac("sha256", "the sender's own secret")
        .update(body)
        .digest("hex");

      const received = yield* h.receive("/stripe", {
        body,
        headers: {
          "content-type": "application/json",
          "webhook-signature": theirs,
        },
      });
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("delivered");

      const [arrived] = h.destinations.arrivalsOf(deliveryId);
      if (arrived === undefined) throw new Error("the delivery did not arrive");
      expect(arrived.headers["webhook-signature"]).toBe(theirs);
      expect(arrived.headers["webhook-id"]).toBeUndefined();
      expect(arrived.headers["webhook-timestamp"]).toBeUndefined();
    }),
);

it.effect(
  "a bot source never re-signs historical input with the newly installed source secret",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make({ botSource: "stripe" });
      yield* h.client.applyRouting(verifying);
      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* setSecret(h, "stripe", stripeSecret);
      const body = '{"id":"evt_before_enrollment"}';
      const sent = stripeSignature(
        stripeSecret,
        (yield* unixSeconds) - 120,
        body,
      );
      const received = yield* h.receive("/stripe", {
        body,
        headers: { "stripe-signature": sent },
      });
      const [id] = received.deliveries;
      if (!id) throw new Error("no delivery");
      yield* setSecret(h, "stripe", "whsec_replacement_after_enrollment");
      yield* h.settled(id);
      const [arrival] = h.destinations.arrivalsOf(id);
      if (!arrival) throw new Error("no arrival");
      expect(arrival.headers["stripe-signature"] === sent).toBe(true);
      expect(standardVerifies(arrival, yield* revealed(h))).toBe(true);
    }),
);
