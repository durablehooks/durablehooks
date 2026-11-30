/**
 * Reporting usage, run for real against SQLite in memory: when a report
 * goes, what it holds, what the ledger's confirmation changes, and how a
 * report nobody confirmed is sent again.
 */
import { describe, expect } from "bun:test";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { it } from "@durablehooks/testing/it";
import { MeterRepository } from "@durablehooks/usage/application/MeterRepository";
import { Metering } from "@durablehooks/usage/application/Metering";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import { DateTime, Duration, Effect, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import {
  environmentId,
  receiveInput,
  TestLayer,
  TestStorageSize,
  TestUsageReports,
  TestUsageWakeup,
  testLayerWith,
} from "./support.ts";

const noon = Date.UTC(2026, 10, 30, 12, 0, 0);
const at = (millis: number) => DateTime.makeUnsafe(millis);
const minutes = (count: number) => Duration.toMillis(Duration.minutes(count));
const hours = (count: number) => Duration.toMillis(Duration.hours(count));

/** Receives one webhook, and tells metering, as the host does. */
const receive = Effect.gen(function* () {
  const requests = yield* Requests;
  const metering = yield* Metering;
  yield* requests.receive(receiveInput());
  yield* metering.counted;
});

const report = Effect.flatMap(Metering, (metering) =>
  metering.report(environmentId),
);

const sent = Effect.flatMap(TestUsageReports, (reports) =>
  Ref.get(reports.sent),
);

const wakeAt = Effect.flatMap(TestUsageWakeup, (wakeup) =>
  Effect.map(Ref.get(wakeup.at), Option.map(DateTime.toEpochMillis)),
);

/** Forgets the wake-up asked for so far, as an alarm that fired does. */
const woken = Effect.flatMap(TestUsageWakeup, (wakeup) =>
  Ref.set(wakeup.at, Option.none()),
);

const settle = (hour: number, version: number) =>
  Effect.flatMap(Metering, (metering) =>
    metering.settle([new SettledHour({ hour: at(hour), version })]),
  );

describe("Metering", () => {
  it.effect(
    "reads the newest hours back, newest first, with where each stands",
    () =>
      Effect.gen(function* () {
        const metering = yield* Metering;
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* TestClock.adjust("1 hour");
        yield* receive;
        yield* receive;
        yield* report;
        yield* settle(noon, 1);

        const all = yield* metering.recent(10);
        const newest = yield* metering.recent(1);

        expect(all.map((hour) => DateTime.toEpochMillis(hour.hour))).toEqual([
          noon + hours(1),
          noon,
        ]);
        expect(
          all.map((hour) => [
            hour.version,
            hour.sentVersion,
            hour.settledVersion,
            hour.meters["requests"],
          ]),
        ).toEqual([
          [2, 2, 0, 2],
          [1, 1, 1, 1],
        ]);
        expect(newest).toEqual(all.slice(0, 1));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "asks to be woken within the flush interval, and sends nothing before",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* TestClock.adjust("1 minute");
        yield* receive;

        expect(yield* wakeAt).toEqual(Option.some(noon + minutes(5)));
        expect(yield* sent).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("sends one report with each hour's totals and version", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive;
      yield* receive;
      yield* TestClock.adjust("5 minutes");

      const reported = yield* report;
      const reports = yield* sent;

      expect(reports).toHaveLength(1);
      expect(reports[0]?.environmentId).toBe(environmentId);
      expect(reports[0]?.sentAt).toEqual(at(noon + minutes(5)));
      expect(reports[0]?.final).toBe(false);
      expect(reports[0]?.storageBytes).toBe(4096);
      expect(reports[0]?.hours.map((hour) => hour.hour)).toEqual([at(noon)]);
      expect(reports[0]?.hours[0]?.version).toBe(2);
      expect(reports[0]?.hours[0]?.meters).toEqual({
        requests: 2,
        request_bytes: 2 * receiveInput().body.byteLength,
        attempts: 0,
        relay_attempts: 0,
        delivered: 0,
        failed: 0,
      });
      expect(reported.sent).toEqual([at(noon)]);
      // Sent again if the ledger has not confirmed it in ten minutes.
      expect(reported.nextWakeAt).toEqual(at(noon + minutes(15)));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("sends a report without the size when it cannot be read", () =>
    Effect.gen(function* () {
      const storage = yield* TestStorageSize;
      yield* Ref.set(storage.bytes, null);
      yield* TestClock.setTime(noon);
      yield* receive;
      yield* report;

      expect((yield* sent)[0]?.storageBytes).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("asks for nothing more once the ledger settles what was sent", () =>
    Effect.gen(function* () {
      const repository = yield* MeterRepository;
      yield* TestClock.setTime(noon);
      yield* receive;
      yield* report;
      yield* settle(noon, 1);
      yield* woken;
      yield* TestClock.adjust("1 hour");

      const again = yield* report;

      expect(again.sent).toEqual([]);
      expect(again.nextWakeAt).toBeNull();
      expect(yield* wakeAt).toEqual(Option.none());
      expect(yield* sent).toHaveLength(1);
      expect((yield* repository.flushState).unconfirmedSends).toBe(0);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "reports an hour again when it was counted between the report and the settle",
    () =>
      Effect.gen(function* () {
        const repository = yield* MeterRepository;
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* report;
        yield* receive;
        yield* settle(noon, 1);

        const [row] = yield* repository.unsettled({
          limit: 10,
          after: undefined,
        });
        yield* TestClock.adjust("5 minutes");
        const again = yield* report;

        expect(row?.version).toBe(2);
        expect(row?.settledVersion).toBe(1);
        expect(again.sent).toEqual([at(noon)]);
        expect((yield* sent).map((r) => r.hours[0]?.version)).toEqual([1, 2]);
        // Something was still unsettled, so the send stayed unconfirmed.
        expect((yield* repository.flushState).unconfirmedSends).toBe(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a confirmation of an older version never settles a newer one",
    () =>
      Effect.gen(function* () {
        const repository = yield* MeterRepository;
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* receive;
        yield* report;
        yield* settle(noon, 2);
        yield* settle(noon, 1);
        // And one for a version it never had stops at the one it has.
        yield* settle(noon, 9);
        yield* receive;

        const [row] = yield* repository.unsettled({
          limit: 10,
          after: undefined,
        });

        expect(row?.version).toBe(3);
        expect(row?.settledVersion).toBe(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a report that cannot be sent changes nothing, and asks again after the interval",
    () =>
      Effect.gen(function* () {
        const reports = yield* TestUsageReports;
        const repository = yield* MeterRepository;
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* Ref.set(reports.broken, true);
        yield* woken;

        const refused = yield* report;

        expect(refused.refused).toBe(true);
        expect(refused.sent).toEqual([]);
        expect(refused.nextWakeAt).toEqual(at(noon + minutes(5)));
        expect(yield* wakeAt).toEqual(Option.some(noon + minutes(5)));
        expect(yield* repository.unsent(10)).toHaveLength(1);
        expect((yield* repository.flushState).lastSentAt).toBeNull();

        yield* Ref.set(reports.broken, false);
        yield* TestClock.adjust("5 minutes");
        expect((yield* report).sent).toEqual([at(noon)]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "sends unconfirmed hours again after 10 minutes, then 20, 40, and an hour at most",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive;
        const first = yield* report;
        expect(first.nextWakeAt).toEqual(at(noon + minutes(10)));

        // Woken early (the sweep's alarm, say): nothing goes, and it asks
        // again for the end of the wait.
        yield* TestClock.adjust("9 minutes");
        const early = yield* report;
        expect(early.sent).toEqual([]);
        expect(early.nextWakeAt).toEqual(at(noon + minutes(10)));

        const waits: Array<number> = [];
        let now = noon + minutes(10);
        for (let send = 0; send < 5; send++) {
          yield* TestClock.setTime(now);
          const again = yield* report;
          expect(again.sent).toEqual([at(noon)]);
          const next = DateTime.toEpochMillis(again.nextWakeAt!);
          waits.push((next - now) / minutes(1));
          now = next;
        }

        expect(waits).toEqual([20, 40, 60, 60, 60]);
        expect(yield* sent).toHaveLength(6);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "sends more hours than one report holds in several, one after the other",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        for (let hour = 0; hour < 5; hour++) {
          yield* TestClock.setTime(noon + hours(hour));
          yield* receive;
        }
        const now = noon + hours(4);

        const first = yield* report;
        yield* TestClock.adjust("1 second");
        const second = yield* report;
        yield* TestClock.adjust("1 second");
        const third = yield* report;

        expect(first.sent).toEqual([at(noon), at(noon + hours(1))]);
        expect(first.nextWakeAt).toEqual(at(now + 1000));
        expect(second.sent).toEqual([at(noon + hours(2)), at(noon + hours(3))]);
        expect(second.nextWakeAt).toEqual(at(now + 2000));
        expect(third.sent).toEqual([at(noon + hours(4))]);
        // Three reports unconfirmed: the wait before sending again is 40
        // minutes.
        expect(third.nextWakeAt).toEqual(at(now + 2000 + minutes(40)));
        expect((yield* sent).map((r) => r.hours.length)).toEqual([2, 2, 1]);
      }).pipe(Effect.provide(testLayerWith([], { maxHoursPerReport: 2 }))),
  );

  it.effect(
    "the final reports hold every unsettled hour, and change nothing",
    () =>
      Effect.gen(function* () {
        const metering = yield* Metering;
        const repository = yield* MeterRepository;
        for (let hour = 0; hour < 5; hour++) {
          yield* TestClock.setTime(noon + hours(hour));
          yield* receive;
        }
        yield* report;
        yield* settle(noon, 1);
        const before = yield* repository.flushState;

        const reports = yield* metering.final(environmentId);

        expect(reports.map((r) => r.final)).toEqual([true, true]);
        expect(reports.map((r) => r.storageBytes)).toEqual([null, null]);
        expect(reports.flatMap((r) => r.hours.map((h) => h.hour))).toEqual([
          at(noon + hours(1)),
          at(noon + hours(2)),
          at(noon + hours(3)),
          at(noon + hours(4)),
        ]);
        expect(yield* sent).toHaveLength(1);
        expect(yield* repository.flushState).toEqual(before);
        expect(yield* repository.unsent(10)).toHaveLength(3);
        expect(yield* metering.final(environmentId)).toEqual(reports);
      }).pipe(Effect.provide(testLayerWith([], { maxHoursPerReport: 2 }))),
  );

  it.effect("has no final report when everything is settled", () =>
    Effect.gen(function* () {
      const metering = yield* Metering;
      yield* TestClock.setTime(noon);
      expect(yield* metering.final(environmentId)).toEqual([]);
      yield* receive;
      yield* report;
      yield* settle(noon, 1);
      expect(yield* metering.final(environmentId)).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("on a fresh start, asks for nothing with nothing to report", () =>
    Effect.gen(function* () {
      const metering = yield* Metering;
      yield* TestClock.setTime(noon);
      yield* metering.schedule;

      expect(yield* wakeAt).toEqual(Option.none());
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "on a fresh start, asks to report what an earlier instance counted, within the interval",
    () =>
      Effect.gen(function* () {
        const metering = yield* Metering;
        const requests = yield* Requests;
        yield* TestClock.setTime(noon);
        // Counted, and the wake-up lost with the instance.
        yield* requests.receive(receiveInput());
        yield* TestClock.adjust("2 minutes");
        yield* metering.schedule;

        expect(yield* wakeAt).toEqual(Option.some(noon + minutes(7)));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "on a fresh start, asks to send again what the ledger has not confirmed",
    () =>
      Effect.gen(function* () {
        const metering = yield* Metering;
        yield* TestClock.setTime(noon);
        yield* receive;
        yield* report;
        yield* woken;
        yield* TestClock.adjust("3 minutes");
        yield* metering.schedule;
        expect(yield* wakeAt).toEqual(Option.some(noon + minutes(10)));

        // Long after the wait: at once.
        yield* woken;
        yield* TestClock.adjust("1 hour");
        yield* metering.schedule;
        expect(yield* wakeAt).toEqual(Option.some(noon + minutes(63)));
      }).pipe(Effect.provide(TestLayer)),
  );
});
