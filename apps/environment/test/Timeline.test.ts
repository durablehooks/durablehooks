/**
 * A request's timeline as the object folds it (docs/timeline.md): a
 * delivery retried on the schedule until it failed and replayed, its
 * stages and its lane step by step, who asked for the replay, and an
 * attempt whole, with the headers its response carried and what was sent,
 * our signature described by its secret's last four and never by its
 * value. What the object answers crosses to the API Worker as it is read
 * here (`object`, under the client), and the API has nothing else to
 * answer with, so neither a signature's value nor a cookie's is in it.
 * That an unknown request or attempt is a 404 at the API is the
 * integration layer's (`test/integration/deliver.test.ts`). On the harness
 * (`support/ObjectHarness.ts`).
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";
import { signaturesIn } from "./support/Signatures.ts";

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = RetrySchedule.defaultWaits.length + 1;

/** A destination that says who answered, and sets a cookie it keeps. */
const answering = (status: number, body: string) =>
  Destinations.status(status, {
    body,
    headers: {
      "x-answered-by": "destination-7",
      "set-cookie": "session=a-session-the-destination-keeps",
    },
  });

it.effect(
  "a request's timeline: retried until it failed, replayed by whoever asked, then delivered, and an attempt read whole",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), answering(500, "still broken"));
      const received = yield* h.receive("/stripe");
      const requestId = received.request.id;
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("failed");

      h.destinations.answer(urlOf("app"), answering(200, "fixed"));
      // Sign-in is off: whoever asked is `anyone`, as the API labels them.
      yield* h.client.replayDelivery(deliveryId, "anyone");
      expect((yield* h.settled(deliveryId)).delivery.status).toBe("delivered");

      const timeline = yield* h.client.requestTimeline(requestId);
      expect(timeline.request.id).toBe(requestId);
      expect(timeline.request.source).toBe("stripe");
      expect(timeline.stages.map((stage) => [stage._tag, stage.state])).toEqual(
        [
          ["Received", "done"],
          ["Verify", "idle"],
          ["Route", "done"],
          ["Deliver", "done"],
        ],
      );
      expect(timeline.stages[1]).toMatchObject({ why: "notVerified" });
      expect(timeline.stages[2]).toMatchObject({
        destinations: [{ deliveryId, destination: "app", by: "arrival" }],
      });
      expect(timeline.stages[3]).toMatchObject({
        delivered: 1,
        failed: 0,
        pending: 0,
      });

      const [lane] = timeline.lanes;
      expect(timeline.lanes).toHaveLength(1);
      expect(lane).toMatchObject({
        deliveryId,
        destination: "app",
        via: "dispatch",
        status: "delivered",
        attempts: attemptsUntilFailed + 1,
      });
      // The attempts a retry's wait apart, the end of them, the replay
      // and who asked, and the attempt it brought.
      expect(lane?.steps.map((step) => step._tag)).toEqual([
        "Attempt",
        ...RetrySchedule.defaultWaits.flatMap(
          () => ["Waited", "Attempt"] as const,
        ),
        "Ended",
        "Replayed",
        "Attempt",
      ]);
      const steps = lane?.steps ?? [];
      expect(
        steps.flatMap((step) =>
          step._tag === "Attempt" ? [[step.number, step.status]] : [],
        ),
      ).toEqual([
        ...Array.from({ length: attemptsUntilFailed }, (_, n) => [n + 1, 500]),
        [attemptsUntilFailed + 1, 200],
      ]);
      expect(
        steps.flatMap((step) => (step._tag === "Waited" ? [step.reason] : [])),
      ).toEqual(RetrySchedule.defaultWaits.map(() => "retry"));
      expect(steps.find((step) => step._tag === "Ended")).toMatchObject({
        _tag: "Ended",
        reason: "attempts",
        attempts: attemptsUntilFailed,
      });
      expect(steps.find((step) => step._tag === "Replayed")).toMatchObject({
        _tag: "Replayed",
        by: "anyone",
      });

      // The last attempt whole: what came back, and what we sent.
      const last = steps.at(-1);
      if (last?._tag !== "Attempt") throw new Error("no attempt last");
      const detail = yield* h.client.attempt(deliveryId, last.attemptId);
      expect(detail.attempt.number).toBe(attemptsUntilFailed + 1);
      expect(detail.attempt.outcome).toMatchObject({
        _tag: "Responded",
        status: 200,
      });
      const answered =
        detail.attempt.outcome._tag === "Responded"
          ? (detail.attempt.outcome.headers?.headers ?? [])
          : [];
      expect(answered).toContainEqual({
        name: "x-answered-by",
        value: "destination-7",
      });
      expect(answered).toContainEqual({ name: "set-cookie", value: null });

      const secret = Redacted.value(
        (yield* h.client.revealDestinationSecret("app", "anyone")).secret,
      );
      expect(detail.sent?.added).toContainEqual({
        _tag: "Shown",
        name: "x-durablehooks-delivery-id",
        value: deliveryId,
      });
      expect(detail.sent?.added).toContainEqual({
        _tag: "Signature",
        name: "webhook-signature",
        signers: [
          {
            _tag: "Ours",
            secrets: [{ lastFour: secret.slice(-4), standing: "current" }],
          },
        ],
      });
      for (const forwarded of ["content-type", "stripe-signature"]) {
        expect(detail.sent?.forwarded).toContain(forwarded);
      }
      // Each attempt kept what it was sent with.
      for (const step of steps) {
        if (step._tag !== "Attempt") continue;
        const each = yield* h.client.attempt(deliveryId, step.attemptId);
        expect(each.sent).not.toBeNull();
      }

      // Never a signature's value, nor the cookie's, in either answer, as
      // it leaves the object for the API Worker.
      const texts = [
        JSON.stringify(yield* h.object.requestTimeline(requestId)),
        JSON.stringify(yield* h.object.attempt(deliveryId, last.attemptId)),
      ];
      const signatures = h.destinations
        .arrivalsOf(deliveryId)
        .flatMap((request) =>
          signaturesIn(request.headers["webhook-signature"]),
        );
      expect(signatures).toHaveLength(attemptsUntilFailed + 1);
      for (const text of texts) {
        for (const signature of signatures) {
          expect(text).not.toContain(signature.slice("v1,".length));
        }
        expect(text).not.toContain("a-session-the-destination-keeps");
      }
    }),
);
