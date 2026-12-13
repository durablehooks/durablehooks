/** Expiry is an access boundary even if the object sleeps through its deadline. */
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
      expect(ports.alarm()).toBe(deadline);
      yield* TestClock.adjust("59 minutes");
      expect(yield* box.capture("text/plain", "kept")).toBe(200);
      ports.spendAlarm();
      yield* box.alarm();
      expect(ports.alarm()).toBe(deadline);
      const resumed = yield* wake;
      expect((yield* resumed.inspect())?.requests[0]?.body).toBe("kept");
      yield* TestClock.adjust("1 minute");
      expect(yield* resumed.inspect()).toBeNull();
      expect(yield* resumed.capture("text/plain", "late")).toBe(404);
      ports.spendAlarm();
      yield* resumed.alarm();
      expect((yield* storage.getMany(["inbox", "1"])).size).toBe(0);
      expect(ports.alarm()).toBeNull();
    }),
);
