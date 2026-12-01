/**
 * How events are named: the minute, the scenario and a random suffix,
 * sorting by the minute, and never alike for two events of a minute.
 */
import { describe, expect, test } from "bun:test";
import { CanaryEventId } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import * as EventIds from "../src/domain/EventIds.ts";
import { all } from "../src/scenarios/Scenarios.ts";
import { at, RandomInOrder } from "./support.ts";

describe("event names", () => {
  test("say the minute, the scenario and the suffix, and sort by time", () => {
    const minute = EventIds.minuteOf(at("2026-11-30T12:01:30Z"));
    expect(EventIds.make(minute, "retry", "3f9a0c41d2e7")).toBe(
      "20261130T1201Z-retry-3f9a0c41d2e7" as never,
    );
    expect(
      EventIds.make(minute - 1, "steady", "ffffffffffff") <
        EventIds.make(minute, "fan-out", "000000000000"),
    ).toBe(true);
  });

  test("a minute's prefix sorts after every earlier event and before its own", () => {
    const minute = EventIds.minuteOf(at("2026-11-30T12:01:00Z"));
    const cutoff = EventIds.before(minute);
    expect(EventIds.make(minute - 1, "steady", "ffffffffffff") < cutoff).toBe(
      true,
    );
    expect(EventIds.make(minute, "fan-out", "000000000000") < cutoff).toBe(
      false,
    );
  });
});

it.effect("a suffix is twelve hex digits, drawn anew each time", () =>
  Effect.gen(function* () {
    const drawn = new Set<string>();
    for (let index = 0; index < 100; index++) {
      const suffix = yield* EventIds.suffix;
      expect(suffix).toMatch(/^[0-9a-f]{12}$/);
      drawn.add(suffix);
    }
    expect(drawn.size).toBe(100);
  }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
);

it.effect(
  "every scenario's name, with a suffix, is a name the contract takes",
  () =>
    Effect.gen(function* () {
      const minute = EventIds.minuteOf(at("2026-11-30T12:00:00Z"));
      for (const scenario of all) {
        const id = EventIds.make(minute, scenario.name, yield* EventIds.suffix);
        expect(Schema.is(CanaryEventId)(id)).toBe(true);
      }
    }).pipe(Effect.provide(RandomInOrder)),
);
