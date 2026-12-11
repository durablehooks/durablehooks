/**
 * Retention, as the object runs it (docs/definition.md, "Retention"): with
 * a deployment's retention of two days, a request older than that goes
 * whole on the object's own alarm, its delivery, the delivery's attempts
 * and every change log row about any of them with it, while one received
 * since stays, with its history. On the harness
 * (`support/ObjectHarness.ts`), with the clock moved a day at a time.
 *
 * The rules themselves (the bound, the held rule, the wake-ups) are
 * `adapters/sqlite`'s `Retention.test.ts`; that the setting reaches the
 * deployed object is the integration layer's (`test/integration/
 * receive.test.ts`).
 */
import { expect } from "bun:test";
import { WatchFrame } from "@durablehooks/api/Relay";
import { it } from "@durablehooks/testing/it";
import { Effect, Schema } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

const decodeWatch = Schema.decodeUnknownSync(WatchFrame);

it.effect(
  "a request older than the retention goes whole on the object's alarm, and one received since stays",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make({ retentionDays: 2 });
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);

      const old = yield* h.receive("/stripe");
      const [oldDelivery] = old.deliveries;
      const settledOld = yield* h.settled(oldDelivery!);
      expect(settledOld.delivery.status).toBe("delivered");
      const [oldAttempt] = settledOld.attempts;

      // A day later: the old one is a day old, and kept.
      yield* h.advance("1 day");
      const today = yield* h.receive("/stripe");
      const settledToday = yield* h.settled(today.deliveries[0]!);
      expect(settledToday.delivery.status).toBe("delivered");
      expect((yield* h.client.getRequest(old.request.id)).id).toBe(
        old.request.id,
      );

      // Not yet two days old: kept.
      yield* h.advance("1439 minutes");
      expect((yield* h.client.getRequest(old.request.id)).id).toBe(
        old.request.id,
      );
      // Two days old, the alarm prunes it.
      yield* h.advance("2 minutes");

      const gone = yield* h.client.getRequest(old.request.id).pipe(Effect.flip);
      expect(gone._tag).toBe("RequestNotFound");
      // Whole: its delivery, the delivery's attempt, and every change log
      // row about either, as a watcher reading the log from its start sees.
      const missingDelivery = yield* h.client
        .getDelivery(oldDelivery!)
        .pipe(Effect.flip);
      expect(missingDelivery._tag).toBe("DeliveryNotFound");
      const missingAttempt = yield* h.client
        .attempt(oldDelivery!, oldAttempt!.id)
        .pipe(Effect.flip);
      expect(missingAttempt._tag).toMatch(/NotFound$/);

      const watcher = yield* h.relay.watch(0);
      const subjects = watcher
        .pending()
        .map((text) => decodeWatch(text))
        .flatMap((frame) => (frame._tag === "Change" ? [frame.subjectId] : []));
      expect(subjects).not.toContain(old.request.id);
      expect(subjects).not.toContain(oldDelivery);

      // Received since: kept, with its delivery and its history.
      expect((yield* h.client.getRequest(today.request.id)).id).toBe(
        today.request.id,
      );
      expect(
        (yield* h.client.getDelivery(today.deliveries[0]!)).delivery.status,
      ).toBe("delivered");
      expect(subjects).toContain(today.request.id);
    }),
);
