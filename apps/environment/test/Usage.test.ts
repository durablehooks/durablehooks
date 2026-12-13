/**
 * Usage, from the environment object's side (docs/usage.md, "The
 * pipeline"): what it counts, the reports its alarm hands to the usage
 * queue, what the ledger's confirmation (`settleUsage`) changes, and the
 * last usage a purge hands over and answers. On the harness
 * (`support/ObjectHarness.ts`), on the schedule a deployment runs by
 * default (a report within five minutes of a count, sent again ten minutes
 * later while unconfirmed), with the clock moved: what the queue was
 * handed is `h.sent().usage`, in order.
 *
 * A webhook held by verification is counted on `requests_rejected` and not
 * on `requests`, and reported so; released when it is checked again, it is
 * counted on `requests` then. A test event's request is counted on no
 * meter, and the attempts made delivering it are counted as any. And a
 * paused environment refuses a webhook before it checks its signature: a
 * check says, in the object's log, when it passed a secret over, and none
 * is said while paused.
 *
 * That reports travel the real usage queue and are settled back is the
 * integration layer's (`test/integration/usage-object.test.ts`), and the
 * whole pipeline through the meter and the ledger `usage.test.ts`'s.
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import * as FlushSchedule from "@durablehooks/usage/domain/FlushSchedule";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { Duration, Effect, Logger } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";

const body = '{"type":"invoice.paid"}';

/** The deployment's default interval: a count is reported within it. */
const interval = FlushSchedule.defaults.interval;
/** And the wait before an unconfirmed report is sent again, the first time. */
const resendAfter = FlushSchedule.defaults.resendAfter;

/** The newest hours of the object's meter. */
const hours = (h: ObjectHarness.ObjectHarness) => h.client.usageHours(24);

/** Every report the object handed to the usage queue, oldest first. */
const reports = (h: ObjectHarness.ObjectHarness) => h.sent().usage;

/** Fails each delivery's first attempt, and answers every other. */
const flaky = (): Destinations.Answer => {
  const refusedOnce = new Set<string>();
  return (arrival) => {
    const id = arrival.headers["x-durablehooks-delivery-id"] ?? "";
    if (refusedOnce.has(id)) return Destinations.ok;
    refusedOnce.add(id);
    return Destinations.status(500, { body: "not yet" });
  };
};

it.effect(
  "webhooks are counted and reported within the interval, and sent again until the ledger settles them",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.receive("/stripe", { body });
      yield* h.receive("/stripe", { body });
      const counted = yield* hours(h);
      expect(reports(h)).toEqual([]);

      // Within the interval.
      yield* h.advance(interval);
      const sent = yield* hours(h);
      const [first] = reports(h);
      expect(reports(h)).toHaveLength(1);

      expect(counted).toHaveLength(1);
      expect(counted[0]?.version).toBe(2);
      expect(counted[0]?.meters).toMatchObject({
        requests: 2,
        request_bytes: 2 * body.length,
        deliveries: 0,
        attempts: 0,
      });
      expect(sent[0]?.sentVersion).toBe(2);
      expect(first?.environmentId).toBe(h.environmentId);
      expect(first?.final).toBe(false);
      expect(first?.hours.map((totals) => totals.version)).toEqual([2]);
      expect(first?.hours[0]?.meters).toEqual(counted[0]?.meters);
      expect(first?.storageBytes).toBeGreaterThan(0);

      // Unconfirmed, it is sent again once the wait is over, not before.
      yield* h.advance(Duration.subtract(resendAfter, Duration.seconds(1)));
      expect(reports(h)).toHaveLength(1);
      yield* h.advance("1 second");
      expect(reports(h)).toHaveLength(2);
      expect(reports(h)[1]?.hours.map((totals) => totals.version)).toEqual([2]);

      yield* h.client.settleUsage([
        new SettledHour({ hour: sent[0]!.hour, version: 2 }),
      ]);
      const after = yield* hours(h);
      expect(after[0]?.settledVersion).toBe(2);
      expect(after[0]?.sentVersion).toBe(2);
      // Settled, it is sent no more.
      yield* h.advance("2 hours");
      expect(reports(h)).toHaveLength(2);
      expect(h.alarm()).toBeNull();
    }),
);

it.effect(
  "a delivery a replay creates is reported within the interval, with nothing else to wake the object",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // Routed nowhere yet: one request, no delivery.
      const { request } = yield* h.receive("/stripe", { body });
      yield* h.advance(interval);
      const first = yield* hours(h);
      expect(first[0]?.sentVersion).toBe(1);
      yield* h.client.settleUsage([
        new SettledHour({ hour: first[0]!.hour, version: 1 }),
      ]);
      // Past the wake-up left from before it was settled: it has fired,
      // found nothing to send again, and nothing is left to wake for.
      yield* h.advance(resendAfter);
      expect(h.alarm()).toBeNull();
      const before = reports(h).length;

      // Paused, the replay's delivery is stored and told to nobody: no
      // attempt follows it, so only the replay itself can ask for the
      // report.
      yield* h.client.pause();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      const replayed = yield* h.client.replayRequest(
        request.id,
        null,
        "anyone",
      );
      expect(replayed).toHaveLength(1);
      expect(h.alarm()).not.toBeNull();

      yield* h.advance(interval);
      const reported = yield* hours(h);
      expect(reported[0]?.sentVersion).toBe(2);
      expect(reported[0]?.meters["deliveries"]).toBe(1);
      expect(reports(h).length).toBe(before + 1);
      expect(h.sent().dispatch).toEqual([]);
    }),
);

it.effect("a paused environment still reports what it counted", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    yield* h.receive("/stripe", { body });
    yield* h.client.pause();

    yield* h.advance(interval);
    const reported = yield* hours(h);
    yield* h.client.resume();

    expect(reported[0]?.sentVersion).toBe(1);
    expect(reported[0]?.meters["requests"]).toBe(1);
    expect(reports(h)[0]?.hours[0]?.meters["requests"]).toBe(1);
  }),
);

it.effect(
  "the sweep's wake-up still works beside usage's: a retry goes out, and both attempts are counted and reported",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), flaky());
      const { deliveries } = yield* h.receive("/stripe", { body });
      const deliveryId = deliveries[0]!;

      const delivered = yield* h.settled(deliveryId);
      yield* h.advance(interval);
      const reported = yield* hours(h);

      expect(delivered.delivery.status).toBe("delivered");
      expect(delivered.attempts).toHaveLength(2);
      expect(h.destinations.arrivalsOf(deliveryId)).toHaveLength(2);
      expect(reported[0]?.sentVersion).toBe(reported[0]?.version);
      expect(reported[0]?.meters).toMatchObject({
        requests: 1,
        deliveries: 1,
        attempts: 2,
        delivered: 1,
        failed: 0,
      });
      // What went on the queue is what was counted.
      expect(reports(h).at(-1)?.hours.at(-1)).toMatchObject({
        version: reported[0]?.version,
        meters: reported[0]?.meters,
      });
    }),
);

/** The final reports the object handed to the queue. */
const finalReports = (h: ObjectHarness.ObjectHarness): Array<UsageReport> =>
  reports(h).filter((report) => report.final);

it.effect(
  "a purge puts its last usage on the queue and answers the same, and purging again answers it and sends nothing",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.receive("/stripe", { body });
      yield* h.receive("/stripe", { body });
      const counted = yield* hours(h);

      const purged = yield* h.client.purge();
      // Handed to the queue before storage was emptied.
      const queued = finalReports(h);
      const again = yield* h.client.purge();
      const usage = yield* h.client.usageHours(24).pipe(Effect.flip);
      const settled = yield* h.client.settleUsage([]).pipe(Effect.flip);
      yield* h.advance("1 hour");

      expect(purged).toHaveLength(1);
      expect(purged[0]?.environmentId).toBe(h.environmentId);
      expect(purged[0]?.final).toBe(true);
      expect(purged[0]?.storageBytes).toBeNull();
      expect(purged[0]?.hours.map((totals) => totals.meters)).toEqual(
        counted.map((hour) => hour.meters),
      );
      expect(queued).toEqual([...purged]);
      expect(again).toEqual(purged);
      // A second purge answers from the marker, and sends nothing; nor
      // does anything after.
      expect(reports(h)).toEqual(queued);
      expect(usage._tag).toBe("EnvironmentGone");
      expect(settled._tag).toBe("EnvironmentGone");
    }),
);

it.effect(
  "a purge has no final report once the ledger settled every hour",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.receive("/stripe", { body });
      yield* h.advance(interval);
      const [sent] = yield* hours(h);
      expect(sent?.sentVersion).toBe(1);
      yield* h.client.settleUsage([
        new SettledHour({ hour: sent!.hour, version: 1 }),
      ]);

      expect(yield* h.client.purge()).toEqual([]);
      expect(finalReports(h)).toEqual([]);
    }),
);

it.effect("an environment that stored nothing has no last usage", () =>
  Effect.gen(function* () {
    const h = yield* ObjectHarness.make();
    expect(yield* h.client.purge()).toEqual([]);
    expect(yield* h.client.purge()).toEqual([]);
    // And sends none.
    yield* h.advance("1 hour");
    expect(reports(h)).toEqual([]);
  }),
);

it.effect(
  "a webhook held by verification is counted as rejected, not as a request, and reported so",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // `stripe` verifies, and has no secret: every webhook from it is held.
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: { app: { url: urlOf("app") } },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      const held = yield* h.receive("/stripe", { body });
      const delivered = yield* h.receive("/linear", { body });
      const counted = yield* hours(h);
      yield* h.advance(interval);

      expect(held.deliveries).toEqual([]);
      expect(held.held).toBe(true);
      expect(delivered.held).toBe(false);
      expect(counted[0]?.meters).toMatchObject({
        requests: 1,
        request_bytes: body.length,
        requests_rejected: 1,
      });
      const both = reports(h).find((report) =>
        report.hours.some((totals) => totals.version === 2),
      );
      expect(both?.hours[0]?.meters).toEqual(counted[0]?.meters);
    }),
);

it.effect(
  "a held webhook released when it is checked again is counted as a request then; its rejection stays",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: {},
          connections: [],
        }),
      );
      const held = yield* h.receive("/stripe", { body });
      const before = yield* hours(h);
      // The source no longer verifies: checking it again releases it.
      yield* h.client.applyRouting(
        routing({ destinations: {}, connections: [] }),
      );
      const checked = yield* h.client.verifyRequest(held.request.id, "anyone");
      const again = yield* h.client.verifyRequest(held.request.id, "anyone");
      const counted = yield* hours(h);

      expect(held.held).toBe(true);
      expect(before[0]?.meters).toMatchObject({
        requests: 0,
        request_bytes: 0,
        requests_rejected: 1,
      });
      expect(checked.outcome).toBe("released");
      expect(checked.verification).toBeNull();
      expect(counted[0]?.meters["verified_receipts"]).toBeUndefined();
      expect(again.outcome).toBe("notHeld");
      expect(counted[0]?.meters).toMatchObject({
        requests: 1,
        request_bytes: body.length,
        requests_rejected: 1,
      });
    }),
);

it.effect(
  "a test event's request is counted on no meter; delivering it is counted as any attempt",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), flaky());
      const sent = yield* h.client.testEvent({
        source: "stripe",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(body),
        fault: null,
      });
      // Refused once, then delivered on its retry.
      expect((yield* h.settled(sent.deliveries[0]!)).delivery.status).toBe(
        "delivered",
      );
      const counted = yield* hours(h);

      expect(counted[0]?.meters["verified_dispatches"]).toBeUndefined();
      expect(counted[0]?.meters["verified_recoveries"]).toBeUndefined();
      expect(sent.request.test).toBe(true);
      expect(sent.deliveries).toHaveLength(1);
      expect(counted[0]?.meters).toMatchObject({
        requests: 0,
        request_bytes: 0,
        requests_rejected: 0,
        attempts: 2,
        delivered: 1,
      });
    }),
);

/** How the object says a check passed over a secret its scheme cannot use. */
const passedOver = "secrets the source's scheme cannot use were passed over";

it.effect(
  "a paused environment refuses a webhook from a verifying source before it checks it",
  () =>
    Effect.gen(function* () {
      // What the object logs, as text: each line and what it was about.
      const logged: Array<string> = [];
      const logger = Logger.make((options) => {
        logged.push(JSON.stringify(options.message));
      });
      /** How often a check said it passed over a secret of `source`. */
      const mentions = (source: string) =>
        logged.filter(
          (line) =>
            line.includes(passedOver) && line.includes(`"source":"${source}"`),
        ).length;

      yield* Effect.gen(function* () {
        const h = yield* ObjectHarness.make();
        // A secret Standard Webhooks cannot make a key of, set while
        // `signed` did not verify; then routing has it verify so. A check
        // of a webhook from it passes the secret over, and says so.
        yield* h.client.setSourceSecret({
          source: "signed",
          secret: SigningSecret.make("not base64 at all!"),
          keepPreviousSeconds: 0,
          setBy: "anyone",
        });
        yield* h.client.applyRouting(
          routing({
            sources: { signed: { verify: "standard-webhooks" } },
            destinations: {},
            connections: [],
          }),
        );
        yield* h.client.pause();

        const refused = yield* h
          .receive("/signed", { body: "{}" })
          .pipe(Effect.flip);
        const whilePaused = mentions("signed");
        yield* h.client.resume();
        const checked = yield* h.receive("/signed", { body: "{}" });

        expect(refused._tag).toBe("EnvironmentPaused");
        // Nothing was checked, so nothing was decrypted, while paused.
        expect(whilePaused).toBe(0);
        // Once resumed it is checked, and says so: so it would have been
        // said, had a check run while paused.
        expect(checked.held).toBe(true);
        expect(mentions("signed")).toBe(1);
        // Nothing was stored while paused: the one counted is the one after.
        expect((yield* hours(h))[0]?.meters).toMatchObject({
          requests: 0,
          requests_rejected: 1,
        });
      }).pipe(Effect.provide(Logger.layer([logger])));
    }),
);

it.effect(
  "only verified hosted traffic activates and automatic retries recover",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const secret = "synthetic-github-key";
      yield* h.client.setSourceSecret({
        source: "github",
        secret: SigningSecret.make(secret),
        keepPreviousSeconds: 0,
        setBy: "anyone",
      });
      const route = (local: boolean) =>
        routing({
          sources: { github: { verify: "github" } },
          destinations: {
            app: local
              ? { url: "http://localhost:3000", via: "listen" }
              : { url: urlOf("app") },
          },
          connections: [{ source: "github", destination: "app" }],
        });
      const signed = {
        body,
        headers: {
          "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        },
      };
      yield* h.client.applyRouting(route(true));
      yield* h.receive("/github", signed);
      yield* h.client.applyRouting(route(false));
      h.destinations.answer(urlOf("app"), flaky());
      yield* h.receive("/github", { body });
      const received = yield* h.receive("/github", signed);
      yield* h.settled(received.deliveries[0]!);
      expect((yield* hours(h))[0]?.meters).toMatchObject({
        verified_receipts: 1,
        verified_dispatches: 1,
        verified_recoveries: 1,
        requests_rejected: 1,
      });
      // A successful replay is another dispatch, never another receipt or
      // an automatic recovery merely because a prior run had a retry.
      yield* h.client.replayDelivery(received.deliveries[0]!, "anyone");
      yield* h.settled(received.deliveries[0]!);
      expect((yield* hours(h))[0]?.meters).toMatchObject({
        verified_receipts: 1,
        verified_dispatches: 2,
        verified_recoveries: 1,
      });
    }),
);
