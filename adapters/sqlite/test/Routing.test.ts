/** Routing, applied and read back on SQLite in memory. */
import { describe, expect } from "bun:test";
import { Routing } from "@durablehooks/routing/application/Routing";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog } from "../src/schema.ts";
import { environmentId, TestLayer } from "./support.ts";

const definition = (url: string) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: { billing: { url } },
    connections: [{ source: "stripe", destination: "billing" }],
  });

describe("Routing on SQLite", () => {
  it.effect(
    "an environment starts with routing that sends nothing anywhere",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;

        const current = yield* routing.current;

        expect(current.version).toBe(0);
        expect(current.appliedAt).toBeNull();
        expect(current.definition).toEqual(RoutingDefinition.empty);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "applying a definition replaces the one in force and counts the version up",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* TestClock.setTime(Date.UTC(2026, 10, 26, 12, 0, 0));

        const first = yield* routing.apply({
          environmentId,
          definition: definition("http://localhost:3000/a"),
        });
        const second = yield* routing.apply({
          environmentId,
          definition: definition("http://localhost:3000/b"),
        });
        const current = yield* routing.current;

        expect([first.version, second.version]).toEqual([1, 2]);
        expect(current.version).toBe(2);
        expect(current.definition).toEqual(
          definition("http://localhost:3000/b"),
        );
        expect(current.appliedAt && DateTime.formatIso(current.appliedAt)).toBe(
          "2026-11-26T12:00:00.000Z",
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("each application is recorded in the change log", () =>
    Effect.gen(function* () {
      const routing = yield* Routing;
      const db = yield* Database;

      yield* routing.apply({
        environmentId,
        definition: definition("http://localhost:3000/a"),
      });
      const log = yield* db
        .select()
        .from(changeLog)
        .orderBy(asc(changeLog.seq));

      expect(log.map((row) => [row.kind, row.subjectId])).toEqual([
        ["RoutingApplied", "routing"],
      ]);
      expect(log[0]?.payload).toMatchObject({ version: 1 });
    }).pipe(Effect.provide(TestLayer)),
  );
});
