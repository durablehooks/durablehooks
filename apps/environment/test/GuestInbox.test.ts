/** Expiry is an access boundary even if the object sleeps through its deadline. */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Clock, Context, Effect } from "effect";
import { TestClock } from "effect/testing";
import { AlarmStore } from "../src/AlarmStore.ts";
import * as GuestInboxCore from "../src/GuestInboxCore.ts";
import { ObjectStorage } from "../src/ObjectStorage.ts";
import * as ObjectPorts from "./support/ObjectPorts.ts";

it.effect(
  "capture does not renew an inbox and its alarm erases all data after eviction",
  () =>
    Effect.gen(function* () {
      const ports = ObjectPorts.make();
      const storage = Context.get(ports.context, ObjectStorage);
      const wake = GuestInboxCore.make(
        storage,
        Context.get(ports.context, AlarmStore),
      );
      const box = yield* wake;
      expect(yield* box.capture("text/plain", "ignored")).toBe(404);
      const deadline = (yield* Clock.currentTimeMillis) + 3600000;
      expect(yield* box.create()).toBe(deadline);
      expect(yield* box.activeUntil()).toBe(deadline);
      expect(ports.alarm()).toBe(deadline);
      yield* TestClock.adjust("59 minutes");
      expect(yield* box.capture("text/plain", "kept")).toBe(200);
      ports.spendAlarm();
      yield* box.alarm();
      expect(ports.alarm()).toBe(deadline);
      const resumed = yield* wake;
      expect((yield* resumed.inspect())?.requests[0]?.body).toBe("kept");
      yield* TestClock.adjust("1 minute");
      expect(yield* resumed.activeUntil()).toBeNull();
      expect(yield* resumed.inspect()).toBeNull();
      expect(yield* resumed.capture("text/plain", "late")).toBe(404);
      ports.spendAlarm();
      yield* resumed.alarm();
      expect((yield* storage.getMany(["inbox", "1"])).size).toBe(0);
      expect(ports.alarm()).toBeNull();
    }),
);

it.effect(
  "an inbox can be kept in exactly one environment, including after expiry and eviction",
  () =>
    Effect.gen(function* () {
      const ports = ObjectPorts.make();
      const storage = Context.get(ports.context, ObjectStorage);
      const wake = GuestInboxCore.make(
        storage,
        Context.get(ports.context, AlarmStore),
      );
      const guest = yield* wake;
      const first = EnvironmentId.local;
      const second = EnvironmentId.EnvironmentId.make(
        "env_00000000000000000000000001",
      );
      expect(yield* guest.claim(first)).toBe(false);
      yield* guest.create();
      yield* guest.capture("text/plain", "private");
      const winners = yield* Effect.all(
        [guest.claim(first), guest.claim(second)],
        { concurrency: 2 },
      );
      expect(winners.filter(Boolean)).toHaveLength(1);
      const winner = winners[0] ? first : second;
      expect(yield* guest.claim(winner)).toBe(true);
      expect(yield* guest.activeUntil()).toBeNull();
      expect(yield* guest.inspect()).toBeNull();
      expect(yield* guest.capture("text/plain", "racing")).toBe(503);
      yield* TestClock.adjust("1 hour");
      ports.spendAlarm();
      yield* (yield* wake).alarm();
      expect((yield* storage.getMany(["inbox", "1"])).size).toBe(0);
      const restored = yield* wake;
      expect(yield* restored.target()).toBe(winner);
      expect(yield* restored.claim(winners[0] ? second : first)).toBe(false);
    }),
);

it.effect("only one browser can redeem a pairing code before it expires", () =>
  Effect.gen(function* () {
    const ports = ObjectPorts.make();
    const guest = yield* GuestInboxCore.make(
      Context.get(ports.context, ObjectStorage),
      Context.get(ports.context, AlarmStore),
    );
    yield* guest.create();
    yield* guest.pair("right", "sealed");
    expect(yield* guest.redeem("wrong")).toBeNull();
    const results = yield* Effect.all(
      [guest.redeem("right"), guest.redeem("right")],
      { concurrency: 2 },
    );
    expect(results.filter(Boolean)).toEqual(["sealed"]);
    yield* guest.pair("new", "second");
    yield* TestClock.adjust("5 minutes");
    expect(yield* guest.redeem("new")).toBeNull();
  }),
);
