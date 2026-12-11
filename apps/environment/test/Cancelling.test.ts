/**
 * Cancelling a delivery by hand (docs/definition.md, "Cancelling a
 * delivery"), as the object decides it: one being sent is refused, and
 * says so. On the harness (`support/ObjectHarness.ts`). Through the API,
 * that refusal as a 409 and a retrying one cancelled, refused once
 * settled and replayed after, are the integration layer's
 * (`test/integration/deliver.test.ts`).
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Latch } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

it.effect(
  "a delivery being sent is not cancelled: refused, and saying so",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      // Keeps the attempt waiting until the test lets it answer.
      const stalled = yield* Latch.make(false);
      h.destinations.answer(
        urlOf("app"),
        Destinations.held(
          stalled,
          Destinations.status(200, { body: "at last" }),
        ),
      );
      const received = yield* h.receive("/stripe");
      const [deliveryId] = received.deliveries;
      if (deliveryId === undefined) throw new Error("no delivery was created");
      yield* h.drain;
      expect(h.destinations.arrivalsOf(deliveryId)).toHaveLength(1);

      const sending = yield* h.client
        .cancelDelivery(deliveryId, "anyone")
        .pipe(Effect.flip);
      expect(sending).toMatchObject({
        _tag: "DeliverySending",
        id: deliveryId,
        message: "This delivery is being sent. Try again in a moment.",
      });

      yield* stalled.open;
      const delivered = yield* h.settled(deliveryId);
      expect(delivered.delivery.status).toBe("delivered");
    }),
);
