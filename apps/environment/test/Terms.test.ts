/**
 * The terms the meter tells an environment with each settle
 * (docs/billing.md, "Where it is decided"), as the object acts on them: a
 * sender's webhook refused with `AllowanceReached` while `refuseUntil` is
 * ahead, stored and counted nowhere, until told otherwise or the moment
 * passes; a test event taken all the same; a webhook that would be held
 * refused with `HeldNotKept` while `refuseHeldUntil` is, and kept nowhere;
 * and the terms' days of history winning over the deployment's. On the
 * harness (`support/ObjectHarness.ts`), told through `settleUsage` as the
 * meter tells them, with the clock moved.
 *
 * How ingest answers the two refusals (429 with `Retry-After`, 401) is
 * `apps/ingest/test/IngestHandler.test.ts`'s; the whole path, from the
 * meter's sum to ingest's 429, `test/integration/billing.test.ts`'s; the
 * rules of keeping terms (in the order decided, the schedule retried)
 * `adapters/sqlite`'s `Intake.test.ts` and `Retention.test.ts`.
 */
import { expect } from "bun:test";
import { Terms } from "@durablehooks/environment/Terms";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";

const body = '{"type":"invoice.paid"}';

/** Tells the object terms, as the meter does with a settle of no hours. */
const tell = (
  h: ObjectHarness.ObjectHarness,
  terms: Partial<typeof Terms.Type> = {},
) =>
  Effect.gen(function* () {
    const decidedAt = yield* DateTime.now;
    yield* h.client.settleUsage(
      [],
      new Terms({ ...Terms.none(decidedAt), ...terms }),
    );
  });

const inAnHour = Effect.map(DateTime.now, (now) =>
  DateTime.addDuration(now, Duration.hours(1)),
);

it.effect(
  "while the terms refuse webhooks, one is refused until then and stored and counted nowhere; a test event is taken",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const until = yield* inAnHour;
      yield* tell(h, { refuseUntil: until });

      const refused = yield* h.receive("/stripe", { body }).pipe(Effect.flip);
      const test = yield* h.client.testEvent({
        source: "stripe",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(body),
        fault: null,
      });
      const listed = yield* h.client.listRequests({ limit: 50 });
      const counted = yield* h.client.usageHours(24);

      expect(refused._tag).toBe("AllowanceReached");
      expect(refused._tag === "AllowanceReached" && refused.until).toBe(
        DateTime.toEpochMillis(until),
      );
      expect(test.request.test).toBe(true);
      // Only the test event was stored, and, routed nowhere, it is on no
      // meter: no hour has a count.
      expect(listed.items.map((item) => item.id)).toEqual([test.request.id]);
      expect(counted).toEqual([]);
    }),
);

it.effect(
  "a refusal ends when the terms told next say none, or when its moment passes",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* tell(h, { refuseUntil: yield* inAnHour });
      expect(
        (yield* h.receive("/stripe", { body }).pipe(Effect.flip))._tag,
      ).toBe("AllowanceReached");

      // Told terms with no refusal, it takes webhooks again.
      yield* h.advance("1 second");
      yield* tell(h);
      const taken = yield* h.receive("/stripe", { body });

      // Told a refusal again, it takes them once the hour has passed,
      // told nothing more.
      yield* h.advance("1 second");
      yield* tell(h, { refuseUntil: yield* inAnHour });
      yield* h.advance("1 hour");
      const later = yield* h.receive("/stripe", { body });
      const counted = yield* h.client.usageHours(24);

      expect(taken.held).toBe(false);
      expect(later.held).toBe(false);
      expect(
        counted.reduce((sum, hour) => sum + (hour.meters["billable"] ?? 0), 0),
      ).toBe(2);
    }),
);

it.effect(
  "while the terms refuse held webhooks, one that would be held is kept nowhere, and one that would not is taken",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // `stripe` verifies, and has no secret: every webhook from it is held.
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: {},
          connections: [],
        }),
      );
      yield* tell(h, { refuseHeldUntil: yield* inAnHour });

      const dropped = yield* h.receive("/stripe", { body }).pipe(Effect.flip);
      const taken = yield* h.receive("/linear", { body });
      const listed = yield* h.client.listRequests({ limit: 50 });
      const counted = yield* h.client.usageHours(24);

      expect(dropped._tag).toBe("HeldNotKept");
      expect(taken.held).toBe(false);
      expect(listed.items.map((item) => item.id)).toEqual([taken.request.id]);
      expect(counted[0]?.meters).toMatchObject({
        requests: 1,
        requests_rejected: 0,
      });
    }),
);

it.effect(
  "the terms' days of history win over the deployment's retention",
  () =>
    Effect.gen(function* () {
      // The deployment keeps a month; the plan, two days.
      const h = yield* ObjectHarness.make({ retentionDays: 30 });
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* tell(h, { historyDays: 2 });

      const old = yield* h.receive("/stripe", { body });
      yield* h.settled(old.deliveries[0]!);
      yield* h.advance("2 days");
      yield* h.advance("1 minute");

      const gone = yield* h.client.getRequest(old.request.id).pipe(Effect.flip);
      expect(gone._tag).toBe("RequestNotFound");
    }),
);

it.effect(
  "a lower usage snapshot cannot undo a refusal in the same revision and period",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const snapshot = { revision: 2, periodStart: 0, historyDays: 3 };
      yield* tell(h, { ...snapshot, refuseUntil: yield* inAnHour });
      yield* h.advance("1 second");
      yield* tell(h, snapshot);
      expect(
        (yield* h.receive("/stripe", { body }).pipe(Effect.flip))._tag,
      ).toBe("AllowanceReached");
      yield* tell(h, { ...snapshot, revision: 3, historyDays: 30 });
      yield* h.receive("/stripe", { body });
      yield* h.advance("1 second");
      yield* tell(h, { ...snapshot, refuseUntil: yield* inAnHour });
      yield* h.receive("/stripe", { body });
    }),
);
