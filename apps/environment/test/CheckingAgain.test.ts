/**
 * A held webhook checked again (docs/signatures.md, "Checking again"), as
 * the object does it: one held for a wrong secret, still held while the
 * secret is wrong and why, then verified and given its delivery once it is
 * right, which reaches the destination with a Stripe signature made fresh
 * for that secret; asked again, nothing is done. Every held request of a
 * source checked in one call, and none left held. And the request's
 * timeline (docs/timeline.md): its Verify stage verified on arrival, or
 * failed, held and checked again twice, each check by whoever asked; and
 * what an attempt sent, each signature described by who made it and with
 * which secret's last four, and no signature's value anywhere in the
 * timeline or the attempt as they leave the object for the API Worker,
 * which has nothing else to answer with.
 *
 * Each answer is read as the API answers it (`checkOf`, `checksOf`,
 * `timelineOf`). Sign-in is off, so whoever asked is `anyone`, as the API
 * labels them. On the harness (`support/ObjectHarness.ts`).
 */
import { expect } from "bun:test";
import { checkOf, checksOf } from "@durablehooks/api/CheckAgain";
import { timelineOf } from "@durablehooks/api/Timeline";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, urlOf } from "./support/Routes.ts";
import {
  signaturesIn,
  stripeSignature,
  stripeVerifies,
} from "./support/Signatures.ts";

const stripeSecret = "whsec_stripe_signing_secret_7a1c";
const wrongSecret = "whsec_the_wrong_endpoint_0000";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';

/**
 * A fresh object whose `stripe` and `plain` sources go to `app`: `stripe`
 * verifies as Stripe, `plain` does not.
 */
const setUp = Effect.gen(function* () {
  const h = yield* ObjectHarness.make();
  yield* h.client.applyRouting(
    routing({
      sources: { stripe: { verify: "stripe" } },
      destinations: { app: { url: urlOf("app") } },
      connections: [
        { source: "stripe", destination: "app" },
        { source: "plain", destination: "app" },
      ],
    }),
  );
  h.destinations.answer(urlOf("app"), Destinations.ok);
  const setSecret = (secret: string) =>
    h.client.setSourceSecret({
      source: "stripe",
      secret: SigningSecret.make(secret),
      keepPreviousSeconds: 0,
      setBy: "anyone",
    });
  /** A webhook from `stripe`, signed now with Stripe's secret. */
  const send = Effect.gen(function* () {
    const now = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
    return yield* h.receive("/stripe", {
      body,
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(stripeSecret, now, body),
      },
    });
  });
  const verify = (id: RequestId) =>
    Effect.flatMap(h.client.verifyRequest(id, "anyone"), checkOf);
  return { h, setSecret, send, verify };
});

/**
 * Every signature the destination was sent in these headers: each `v1` of
 * Stripe's and each of ours, without what precedes it.
 */
const signatureValues = (headers: Readonly<Record<string, string>>) => [
  ...[...(headers["stripe-signature"] ?? "").matchAll(/v1=([0-9a-f]+)/g)].map(
    (match) => match[1] ?? "",
  ),
  ...signaturesIn(headers["webhook-signature"]).map((entry) =>
    entry.slice("v1,".length),
  ),
];

/**
 * A request's timeline and its one delivery's last attempt, as the API
 * answers them, and both as they leave the object, as text, once the
 * delivery has settled.
 */
const settledTimeline = (
  h: ObjectHarness.ObjectHarness,
  requestId: RequestId,
) =>
  Effect.gen(function* () {
    const pending = yield* h.client.requestTimeline(requestId);
    const deliveryId = pending.lanes[0]?.deliveryId;
    if (deliveryId === undefined) throw new Error("no delivery");
    yield* h.settled(deliveryId);
    const timeline = yield* Effect.flatMap(
      h.client.requestTimeline(requestId),
      timelineOf,
    );
    const last = (timeline.lanes[0]?.steps ?? [])
      .filter((step) => step._tag === "Attempt")
      .at(-1);
    if (last?._tag !== "Attempt") throw new Error("no attempt");
    const attempt = yield* h.client.attempt(deliveryId, last.attemptId);
    const texts = [
      JSON.stringify(yield* h.object.requestTimeline(requestId)),
      JSON.stringify(yield* h.object.attempt(deliveryId, last.attemptId)),
    ];
    return { timeline, attempt, texts, deliveryId };
  });

it.effect(
  "a webhook held for a wrong secret is delivered, signed, once the secret is right and it is checked again",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send, verify } = yield* setUp;
      yield* setSecret(wrongSecret);
      const sent = yield* send;
      expect(sent.held).toBe(true);
      const requestId = sent.request.id;

      // Checked again with the secret still wrong: still held, and why.
      const still = yield* verify(requestId);
      expect(still.outcome).toBe("held");
      expect(still.verification?.check.verdict).toMatchObject({
        _tag: "Failed",
        reason: { _tag: "NoMatch" },
      });

      yield* setSecret(stripeSecret);
      const checked = yield* verify(requestId);
      expect(checked).toMatchObject({
        requestId,
        source: "stripe",
        outcome: "verified",
        verification: { status: "verified", scheme: "stripe" },
      });
      expect(checked.deliveries).toHaveLength(1);
      const [deliveryId] = checked.deliveries;
      expect((yield* h.settled(deliveryId!)).delivery.status).toBe("delivered");

      const [arrival] = h.destinations.arrivalsOf(deliveryId!);
      if (arrival === undefined) throw new Error("the delivery did not arrive");
      expect(new TextDecoder().decode(arrival.body)).toBe(body);
      expect(arrival.headers["x-durablehooks-verified"]).toBe("true");
      // A real webhook's delivery is not said to be a test.
      expect(arrival.headers["x-durablehooks-test"]).toBeUndefined();
      expect(stripeVerifies(arrival, stripeSecret).matches).toBe(true);

      // Asked again, nothing is done, and no second delivery is made.
      const again = yield* verify(requestId);
      expect(again.outcome).toBe("notHeld");
      expect(again.deliveries).toEqual([]);
      expect(yield* h.client.requestDeliveries(requestId)).toHaveLength(1);
    }),
);

it.effect(
  "a reviewed handler moved to another URL during review queues nothing until reviewed again",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send } = yield* setUp;
      const { request } = yield* send;
      yield* setSecret(stripeSecret);
      const scope = {
        source: "stripe",
        through: request.id,
        expect: [{ destination: "app", via: "dispatch" }],
      } as const;
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: { app: { url: urlOf("second") } },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      const refused = yield* h.client
        .verifyRequests({ ...scope, routingVersion: 1 }, "anyone")
        .pipe(Effect.flip);
      expect(refused._tag).toBe("CheckAgainScopeChanged");
      h.destinations.answer(urlOf("second"), Destinations.ok);
      const reviewed = yield* h.client.verifyRequests(
        { ...scope, routingVersion: 2 },
        "anyone",
      );
      expect(reviewed.checked[0]?.deliveries).toHaveLength(1);
      const again = yield* h.client.verifyRequests(
        { ...scope, routingVersion: 2 },
        "anyone",
      );
      expect(again.checked).toEqual([]);
    }),
);

it.effect(
  "every held request is checked again in one call: those that pass are delivered, and none is left held",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send } = yield* setUp;
      // No secret yet: each is held for NoSecret.
      const ids: Array<string> = [];
      for (let index = 0; index < 3; index++) {
        const sent = yield* send;
        expect(sent.held).toBe(true);
        ids.push(sent.request.id);
      }
      const heldNow = Effect.map(
        h.client.sources(),
        (overview) =>
          overview.sources.find((each) => each.name === "stripe")?.heldNow,
      );
      expect(yield* heldNow).toEqual({ count: 3, more: false });

      yield* setSecret(stripeSecret);
      const batch = yield* Effect.flatMap(
        h.client.verifyRequests({ source: "stripe" }, "anyone"),
        checksOf,
      );
      expect(batch.next).toBeNull();
      expect(batch.checked.map((each) => String(each.requestId))).toEqual(
        [...ids].reverse(),
      );
      expect(batch.checked.every((each) => each.outcome === "verified")).toBe(
        true,
      );
      for (const each of batch.checked) {
        for (const deliveryId of each.deliveries) {
          expect((yield* h.settled(deliveryId)).delivery.status).toBe(
            "delivered",
          );
        }
      }
      expect(h.destinations.arrivals()).toHaveLength(3);

      expect(yield* heldNow).toEqual({ count: 0, more: false });
      const empty = yield* Effect.flatMap(
        h.client.verifyRequests({}, "anyone"),
        checksOf,
      );
      expect(empty).toMatchObject({ checked: [], next: null });
    }),
);

it.effect(
  "a verified webhook's timeline: Verify done on arrival, and what was sent describes each signature, never its value",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send } = yield* setUp;
      yield* setSecret(stripeSecret);
      const sent = yield* send;
      expect(sent.held).toBe(false);

      const { timeline, attempt, texts, deliveryId } = yield* settledTimeline(
        h,
        sent.request.id,
      );
      const verify = timeline.stages.find((stage) => stage._tag === "Verify");
      expect(verify).toMatchObject({ state: "done", why: null });
      expect(
        verify?._tag === "Verify"
          ? verify.checks.map((check) => [
              check.kind,
              check.verification?.status,
              check.by,
            ])
          : [],
      ).toEqual([["arrival", "verified", null]]);
      // The check is typed, as a request's own verdict is.
      expect(
        verify?._tag === "Verify"
          ? verify.checks[0]?.verification?.check.verdict
          : undefined,
      ).toMatchObject({
        _tag: "Verified",
        key: { lastFour: "7a1c", standing: "current" },
      });
      expect(timeline.request.verification?.status).toBe("verified");
      expect(timeline.stages.map((stage) => stage.state)).toEqual([
        "done",
        "done",
        "done",
        "done",
      ]);

      const destination = yield* h.client.revealDestinationSecret(
        "app",
        "anyone",
      );
      expect(attempt.sent?.added).toEqual(
        expect.arrayContaining([
          {
            _tag: "Signature",
            name: "stripe-signature",
            signers: [
              {
                _tag: "Fresh",
                scheme: "stripe",
                secrets: [{ lastFour: "7a1c", standing: "current" }],
              },
            ],
          },
          {
            _tag: "Signature",
            name: "webhook-signature",
            signers: [
              {
                _tag: "Ours",
                secrets: [
                  {
                    lastFour: destination.record.lastFour,
                    standing: "current",
                  },
                ],
              },
            ],
          },
          { _tag: "Shown", name: "x-durablehooks-verified", value: "true" },
        ]),
      );

      const [arrival] = h.destinations.arrivalsOf(deliveryId);
      const values = signatureValues(arrival?.headers ?? {});
      expect(values).toHaveLength(2);
      for (const text of texts) {
        for (const value of values) {
          expect(text).not.toContain(value);
        }
      }
    }),
);

it.effect(
  "a held webhook's timeline: Verify failed, then checked again twice, each by whoever asked, and released",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send, verify } = yield* setUp;
      yield* setSecret(wrongSecret);
      const sent = yield* send;
      expect(sent.held).toBe(true);
      const requestId = sent.request.id;

      // Held: not routed until it passes a check, nothing to deliver.
      const held = yield* Effect.flatMap(
        h.client.requestTimeline(requestId),
        timelineOf,
      );
      expect(
        held.stages.map((stage) => [
          stage._tag,
          stage.state,
          "why" in stage ? stage.why : null,
        ]),
      ).toEqual([
        ["Received", "done", null],
        ["Verify", "failed", null],
        ["Route", "waiting", "held"],
        ["Deliver", "idle", "held"],
      ]);
      expect(held.lanes).toEqual([]);

      expect((yield* verify(requestId)).outcome).toBe("held");
      yield* setSecret(stripeSecret);
      expect((yield* verify(requestId)).outcome).toBe("verified");

      const { timeline, attempt, texts, deliveryId } = yield* settledTimeline(
        h,
        requestId,
      );
      const stage = timeline.stages.find((each) => each._tag === "Verify");
      expect(stage?.state).toBe("done");
      expect(
        stage?._tag === "Verify"
          ? stage.checks.map((check) => [
              check.kind,
              check.verification?.status,
              check.verification?.reason ?? null,
              check.outcome,
              check.by,
            ])
          : [],
      ).toEqual([
        ["arrival", "failed", "NoMatch", null, null],
        ["again", "failed", "NoMatch", "held", "anyone"],
        ["again", "verified", null, "verified", "anyone"],
      ]);
      const route = timeline.stages.find((each) => each._tag === "Route");
      expect(route).toMatchObject({
        state: "done",
        destinations: [{ destination: "app", by: "check" }],
      });
      expect(timeline.lanes.map((lane) => lane.status)).toEqual(["delivered"]);
      expect(attempt.sent?.added).toContainEqual({
        _tag: "Signature",
        name: "stripe-signature",
        signers: [
          {
            _tag: "Fresh",
            scheme: "stripe",
            secrets: [{ lastFour: "7a1c", standing: "current" }],
          },
        ],
      });

      const [arrival] = h.destinations.arrivalsOf(deliveryId);
      const values = signatureValues(arrival?.headers ?? {});
      expect(values).toHaveLength(2);
      for (const text of texts) {
        for (const value of values) {
          expect(text).not.toContain(value);
        }
      }
    }),
);
