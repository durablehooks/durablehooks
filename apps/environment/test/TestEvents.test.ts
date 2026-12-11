/**
 * Test events (`dh trigger`, **Send test event**), as the object makes
 * them: signed with the source's own secret, verified, delivered marked as
 * a test, and answered with no signature; with each fault, held for the
 * reason that fault gives; on a source with no secret, held for
 * `NoSecret`; on one that does not verify, delivered unchecked, and a
 * fault on it refused (`TestEventRefused`, which the API's contract
 * answers 409).
 *
 * Each answer is read as the API answers it (`receivedOf`). On the harness
 * (`support/ObjectHarness.ts`), the delivery sent by the real dispatcher
 * and checked as Stripe's library checks it (`support/Signatures.ts`).
 */
import { expect } from "bun:test";
import { receivedOf } from "@durablehooks/api/TestEvents";
import { detailOf } from "@durablehooks/api/Verdicts";
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { Effect, Schema } from "effect";
import { ReceivedWire, TestEventWire } from "../src/EnvironmentRpc.ts";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, urlOf } from "./support/Routes.ts";
import { stripeVerifies } from "./support/Signatures.ts";

const stripeSecret = "whsec_stripe_signing_secret_7a1c";

/** A Stripe event, as `dh trigger` sends one: a fixture's body. */
const fixtureBody =
  '{"id":"evt_test","object":"event","livemode":false,"type":"payment_intent.succeeded"}';

const encoder = new TextEncoder();
const encodeTestEvent = Schema.encodeSync(TestEventWire);
const decodeReceived = Schema.decodeUnknownSync(ReceivedWire);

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
  /** A test event, as the API asks for one, and as it answers it. */
  const test = (
    source: string,
    options: {
      readonly headers?: Readonly<Record<string, string>>;
      readonly fault?: Fault;
    } = {},
  ) =>
    Effect.flatMap(
      h.client.testEvent({
        source,
        headers: options.headers ?? { "content-type": "application/json" },
        body: encoder.encode(fixtureBody),
        fault: options.fault ?? null,
      }),
      (received) => receivedOf(received, options.fault ?? null),
    );
  return { h, setSecret, test };
});

it.effect(
  "a test event is signed with the source's own secret, verified, delivered marked as a test, and its answer carries no signature",
  () =>
    Effect.gen(function* () {
      const { h, setSecret } = yield* setUp;
      yield* setSecret(stripeSecret);
      const headers = {
        "content-type": "application/json",
        "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
      };

      // As it leaves the object for the API Worker, whole.
      const answered = yield* h.object.testEvent(
        h.environmentId,
        encodeTestEvent({
          source: "stripe",
          headers,
          body: encoder.encode(fixtureBody),
          fault: null,
        }),
      );
      const received = yield* receivedOf(decodeReceived(answered), null);
      expect(received).toMatchObject({
        held: false,
        fault: null,
        verification: { status: "verified", scheme: "stripe" },
      });
      expect(received.deliveries).toHaveLength(1);
      expect(JSON.stringify(answered)).not.toContain("v1=");
      expect(JSON.stringify(received)).not.toContain("v1=");

      const request = yield* Effect.flatMap(
        h.client.getRequest(received.id),
        detailOf,
      );
      expect(request.test).toBe(true);
      expect(request.headers["user-agent"]).toContain("Stripe/1.0");
      const [deliveryId] = received.deliveries;
      expect((yield* h.settled(deliveryId!)).delivery.status).toBe("delivered");
      const [arrival] = h.destinations.arrivalsOf(deliveryId!);
      if (arrival === undefined) throw new Error("the delivery did not arrive");
      expect(new TextDecoder().decode(arrival.body)).toBe(fixtureBody);
      // Its delivery says it is a test, so a handler can refuse it.
      expect(arrival.headers["x-durablehooks-test"]).toBe("true");
      expect(stripeVerifies(arrival, stripeSecret).matches).toBe(true);
    }),
);

it.effect(
  "a test event with each fault is held for the reason that fault gives",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, test } = yield* setUp;
      yield* setSecret(stripeSecret);
      const faults = [
        ["tampered", { _tag: "NoMatch" }],
        [
          "stale",
          {
            _tag: "TimestampOutside",
            differenceSeconds: 600,
            toleranceSeconds: 300,
          },
        ],
        ["unsigned", { _tag: "MissingHeader", header: "stripe-signature" }],
        ["wrong-secret", { _tag: "NoMatch" }],
      ] as const;
      for (const [fault, reason] of faults) {
        const received = yield* test("stripe", { fault });
        expect(received.held).toBe(true);
        expect(received.fault).toBe(fault);
        expect(received.deliveries).toEqual([]);
        expect(received.verification?.check.verdict).toMatchObject({
          _tag: "Failed",
          reason,
        });
      }
      expect(h.sent().dispatch).toEqual([]);
    }),
);

it.effect(
  "a test event on a source with no secret is held for NoSecret; on one that does not verify it is delivered unchecked, and a fault on it is refused",
  () =>
    Effect.gen(function* () {
      const { h, test } = yield* setUp;
      const noSecret = yield* test("stripe");
      expect(noSecret.held).toBe(true);
      expect(noSecret.verification?.reason).toBe("NoSecret");

      const plain = yield* test("plain");
      expect(plain).toMatchObject({ held: false, verification: null });
      expect(plain.deliveries).toHaveLength(1);
      expect((yield* h.settled(plain.deliveries[0]!)).delivery.status).toBe(
        "delivered",
      );

      const refused = yield* test("plain", { fault: "tampered" }).pipe(
        Effect.flip,
      );
      expect(refused).toMatchObject({
        _tag: "TestEventRefused",
        source: "plain",
      });
    }),
);
