/**
 * How many deliveries are in a state now, run for real against SQLite in
 * memory: narrowed as a list is, stopped at the cap, and following a
 * delivery as it changes state, a replay included. The dashboard shows
 * these beside the lists they lead to, so they must agree with them.
 */
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { countCap } from "@durablehooks/delivery/application/DeliveryCount";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { describe, expect } from "bun:test";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { it } from "@durablehooks/testing/it";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { sql as drizzleSql } from "drizzle-orm";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
import { migrationsFolder } from "../src/migrations.ts";
import { relations } from "../src/schema.ts";
import { receiveInput, TestLayer, testLayerWith } from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
const audit = {
  destination: "audit",
  url: "https://audit.example.com/in",
  timeoutSeconds: 5,
  via: "dispatch",
} satisfies DeliveryTarget;

const ok = new Responded({
  status: 200,
  contentType: "text/plain",
  bodyExcerpt: new TextEncoder().encode("ok"),
});
const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

/** No retries: one failed attempt fails a delivery. */
const NoRetries = testLayerWith([]);

/** Receives one request for the targets and returns its deliveries. */
const receiveFor = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.flatMap(Requests, (requests) =>
    Effect.map(
      requests.receive(receiveInput({ targets })),
      (received) => received.deliveries,
    ),
  );

/** Claims a delivery as the dispatcher would, and reports an attempt. */
const attempt = (deliveryId: DeliveryId, outcome: AttemptOutcome) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: job.claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 42,
          outcome,
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

describe("A count of deliveries in a state now", () => {
  it.effect("counts each state, and zero for one nothing is in", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      const [first] = yield* receiveFor(billing);
      const [second] = yield* receiveFor(billing);
      yield* receiveFor(billing);
      yield* attempt(first!, ok);
      yield* attempt(second!, serverError);

      expect(yield* reads.count({ status: "pending" })).toEqual({
        count: 1,
        more: false,
      });
      expect(yield* reads.count({ status: "delivered" })).toEqual({
        count: 1,
        more: false,
      });
      expect(yield* reads.count({ status: "failed" })).toEqual({
        count: 1,
        more: false,
      });
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("is narrowed by destination and by when it was created", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      yield* receiveFor(billing, audit);
      yield* TestClock.adjust("1 hour");
      const since = yield* DateTime.now;
      yield* receiveFor(billing, audit);
      yield* receiveFor(billing);

      expect(yield* reads.count({ status: "pending" })).toEqual({
        count: 5,
        more: false,
      });
      expect(
        yield* reads.count({ status: "pending", destination: "audit" }),
      ).toEqual({ count: 2, more: false });
      expect(yield* reads.count({ status: "pending", since })).toEqual({
        count: 3,
        more: false,
      });
      expect(
        yield* reads.count({
          status: "pending",
          destination: "audit",
          since,
        }),
      ).toEqual({ count: 1, more: false });
      expect(
        yield* reads.count({ status: "pending", destination: "nowhere" }),
      ).toEqual({ count: 0, more: false });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("stops at the cap, and says only that there are more", () =>
    Effect.gen(function* () {
      const reads = yield* DeliveryReads;
      for (let i = 0; i < countCap; i++) {
        yield* receiveFor(billing);
      }
      const atCap = yield* reads.count({ status: "pending" });
      yield* receiveFor(billing);
      const pastCap = yield* reads.count({ status: "pending" });

      expect(atCap).toEqual({ count: countCap, more: false });
      expect(pastCap).toEqual({ count: countCap, more: true });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a failed delivery replayed and delivered is no longer counted as failed",
    () =>
      Effect.gen(function* () {
        const reads = yield* DeliveryReads;
        const replays = yield* Replays;
        const [deliveryId] = yield* receiveFor(billing);
        yield* attempt(deliveryId!, serverError);
        const failed = yield* reads.count({ status: "failed" });

        yield* replays.replay(deliveryId!);
        const replayed = yield* reads.count({ status: "pending" });
        yield* attempt(deliveryId!, ok);

        expect(failed).toEqual({ count: 1, more: false });
        expect(replayed).toEqual({ count: 1, more: false });
        expect(yield* reads.count({ status: "failed" })).toEqual({
          count: 0,
          more: false,
        });
        expect(yield* reads.count({ status: "pending" })).toEqual({
          count: 0,
          more: false,
        });
        expect(yield* reads.count({ status: "delivered" })).toEqual({
          count: 1,
          more: false,
        });
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "reads the partial index of its state, and no more rows than the cap, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, via, status, created_at, due_at)
          SELECT printf('dlv_%05d', i), 'env', 'req',
                 CASE WHEN i % 2 = 0 THEN 'billing' ELSE 'audit' END,
                 'http://x', 'dispatch',
                 CASE WHEN i % 3 = 0 THEN 'failed' ELSE 'pending' END, i, i
          FROM n
        `;
        const plans = yield* Effect.forEach(
          ["pending", "failed"] as const,
          (status) =>
            db.all<{ detail: string }>(
              drizzleSql`EXPLAIN QUERY PLAN ${DeliveryRepositorySqlite.countQuery(
                {
                  limit: countCap + 1,
                  notBefore: undefined,
                  status,
                  destination: "billing",
                },
              )}`,
            ),
        );
        const [counted] = yield* db.all<{ count: number }>(
          DeliveryRepositorySqlite.countQuery({
            limit: countCap + 1,
            notBefore: undefined,
            status: "failed",
            destination: "billing",
          }),
        );

        const [pendingPlan, failedPlan] = plans.map((plan) =>
          plan.map((row) => row.detail).join("\n"),
        );
        expect(pendingPlan).toContain("USING INDEX deliveries_pending_due_at");
        expect(failedPlan).toContain("USING INDEX deliveries_failed_id");
        for (const details of [pendingPlan, failedPlan]) {
          expect(details).not.toMatch(/SCAN deliveries$/m);
        }
        // 333 failed to billing, counted no further than the cap and one.
        expect(counted?.count).toBe(countCap + 1);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a count of delivered ones starts from the newest, so old failures before them are not read",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const plan = yield* db.all<{ detail: string }>(
          drizzleSql`EXPLAIN QUERY PLAN ${DeliveryRepositorySqlite.countQuery({
            limit: countCap + 1,
            notBefore: undefined,
            status: "delivered",
            destination: undefined,
          })}`,
        );
        const details = plan.map((row) => row.detail).join("\n");

        // Off the primary key, which is in `id` order, with no sort. A
        // destination that recovered after many failures has its
        // delivered ones last, and a read in the table's own order would
        // walk every failure to reach them.
        expect(details).toContain("USING INDEX sqlite_autoindex_deliveries_1");
        expect(details).not.toMatch(/SCAN deliveries$/m);
        expect(details).not.toContain("TEMP B-TREE");
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
