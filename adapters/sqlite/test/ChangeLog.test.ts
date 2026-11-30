/**
 * Reading the change log back, as the relay's watchers are sent it: the
 * newest sequence, and the rows after one, oldest first, a page at a time,
 * exactly as the repositories wrote them.
 */
import { describe, expect } from "bun:test";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Routing } from "@durablehooks/routing/application/Routing";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as ChangeLog from "../src/ChangeLog.ts";
import { environmentId, receiveInput, TestLayer } from "./support.ts";

const target = {
  destination: "billing",
  url: "https://billing.example.com/in",
  timeoutSeconds: 30,
  via: "dispatch",
} as const;

describe("the change log, read back", () => {
  it.effect("an environment that never wrote one is at sequence 0", () =>
    Effect.gen(function* () {
      expect(yield* ChangeLog.latest).toBe(0);
      expect(yield* ChangeLog.after(0, 10)).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "gives the rows after a sequence, oldest first, as they were written",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const routing = yield* Routing;
        yield* TestClock.setTime(Date.UTC(2026, 10, 30, 9, 0, 0));

        const { request, deliveries } = yield* requests.receive(
          receiveInput({ targets: [target] }),
        );
        yield* routing.apply({
          environmentId,
          definition: Schema.decodeUnknownSync(RoutingDefinition)({
            destinations: { billing: { url: target.url } },
            connections: [{ source: "stripe", destination: "billing" }],
          }),
        });

        const all = yield* ChangeLog.after(0, 10);
        const latest = yield* ChangeLog.latest;

        expect(all.map((row) => [row.seq, row.kind, row.subjectId])).toEqual([
          [1, "RequestReceived", request.id],
          [2, "DeliveryCreated", deliveries[0]!],
          [3, "RoutingApplied", "routing"],
        ]);
        expect(latest).toBe(3);
        expect(DateTime.toEpochMillis(all[0]!.occurredAt)).toBe(
          Date.UTC(2026, 10, 30, 9, 0, 0),
        );
        expect(all[0]!.payload).toMatchObject({
          _tag: "RequestReceived",
          requestId: request.id,
          path: "/stripe",
          query: "attempt=1",
          source: "stripe",
          contentType: "application/json",
        });
        expect(all[2]!.payload).toMatchObject({
          _tag: "RoutingApplied",
          version: 1,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("reads a page at a time, and nothing past the newest row", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      for (const path of ["/a", "/b", "/c", "/d", "/e"]) {
        yield* requests.receive(receiveInput({ path }));
      }

      const first = yield* ChangeLog.after(0, 2);
      const second = yield* ChangeLog.after(2, 2);
      const last = yield* ChangeLog.after(4, 2);
      const none = yield* ChangeLog.after(5, 2);

      expect(first.map((row) => row.seq)).toEqual([1, 2]);
      expect(second.map((row) => row.seq)).toEqual([3, 4]);
      expect(last.map((row) => row.seq)).toEqual([5]);
      expect(none).toEqual([]);
      expect(last[0]!.payload).toMatchObject({ path: "/e" });
    }).pipe(Effect.provide(TestLayer)),
  );
});
