/** Real control and Usage databases, including migration, hourly boundaries
 * and the retry window between capture and recording its acknowledgement. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import * as Exports from "../src/ProductExports.ts";
import { TestDatabaseWithSignIn, signInSystem } from "./support.ts";
import { UsageTestDatabase } from "./usageSupport.ts";

const hour = Exports.hour;
const at = 2400 * hour;
const databases = Layer.merge(TestDatabaseWithSignIn, UsageTestDatabase);

it.effect(
  "one aggregate per metric excludes adjacent hours, duplicate receipts, renewals and repeat successes",
  () =>
    Effect.gen(function* () {
      const control = yield* ControlDatabase;
      const db = yield* UsageDatabase;
      for (const [id, created] of [
        ["owner", at],
        ["later", at + hour],
      ] as const)
        yield* signInSystem.user({
          id,
          email: id + "@private.example",
          at: created,
        });
      const env = "env_01JDK3V8Q2Z5X7W9B4N6M00001";
      yield* signInSystem.organization({ id: "private", name: "Private", at });
      yield* control.run(
        sql`INSERT INTO environments(id,workspace_id,slug,name,created_at) VALUES(${env},'private','secret','Secret',${at})`,
      );
      for (const [meter, n] of [
        ["requests", 18432],
        ["failed", 7],
        ["verified_receipts", 3],
        ["verified_dispatches", 2],
        ["billable", 29000],
      ] as const)
        yield* db.run(
          sql`INSERT INTO usage_hourly VALUES(${env},${at},${meter},${n},1,0)`,
        );
      yield* db.run(
        sql`INSERT INTO usage_hourly VALUES(${env},${at + hour},'verified_dispatches',2,1,0)`,
      );
      yield* db.run(sql`INSERT INTO billing_periods(subscription_id,workspace_id,start,end,plan,allowance) VALUES
      ('old','renewal',${at - hour},${at},'pro',1),('old','renewal',${at},${at + hour},'pro',1),
      ('new','private',${at + hour - 1},${at + hour * 2},'pro',1)`);
      const rows = [
        { id: "one", hour: at, label: "page requests" },
        { id: "two", hour: at, label: "connections created" },
        { id: "three", hour: at + hour, label: "page requests" },
      ] as const;
      yield* Exports.record(db, rows);
      yield* Exports.record(db, rows);
      const read = (from: number) => Exports.totals(control, db, from, [], []);
      expect(
        (yield* Exports.totals(control, db, at, [], ["private"]))[
          "first successful deliveries"
        ],
      ).toBe(0);
      expect(yield* read(at)).toEqual({
        "page requests": 1,
        "connections created": 1,
        signups: 1,
        "first successful deliveries": 1,
        "webhooks received": 18432,
        "delivery failures": 7,
        "subscription conversions": 1,
      });
      expect((yield* read(at + hour))["first successful deliveries"]).toBe(0);
      const due = at + hour + 900000;
      const batch = yield* Exports.next(db, due, read);
      expect(batch?.hour).toBe(at);
      expect(batch?.events).toHaveLength(7);
      expect(new Set(batch?.events.map((e) => e.uuid)).size).toBe(7);
      expect(JSON.stringify(batch)).not.toContain("private");
      yield* db.run(
        sql`UPDATE usage_hourly SET quantity=999 WHERE meter='requests'`,
      );
      expect(yield* Exports.next(db, due + hour, read)).toEqual(batch);
      yield* Exports.sent(db, at);
      expect(yield* Exports.next(db, due + hour - 1, read)).toBeUndefined();
      yield* control.run(sql`DELETE FROM environments WHERE id=${env}`);
      const other = "env_01JDK3V8Q2Z5X7W9B4N6M00002";
      yield* control.run(
        sql`INSERT INTO environments(id,workspace_id,slug,name,created_at) VALUES(${other},'private','new','New',${at + hour})`,
      );
      for (const meter of ["verified_receipts", "verified_dispatches"])
        yield* db.run(
          sql`INSERT INTO usage_hourly VALUES(${other},${at + hour},${meter},1,1,0)`,
        );
      const second = yield* Exports.next(db, due + 3 * hour, read);
      expect(second?.hour).toBe(at + hour);
      expect(second?.events.map((e) => e.metric)).not.toContain(
        "first successful deliveries",
      );
    }).pipe(Effect.provide(databases), Effect.orDie),
);

it.effect(
  "an expired pending batch resumes with the oldest recoverable hour",
  () =>
    Effect.gen(function* () {
      const db = yield* UsageDatabase;
      const control = yield* ControlDatabase;
      const read = (from: number) => Exports.totals(control, db, from, [], []);
      const due = at + hour + 900000;
      expect((yield* Exports.next(db, due, read))?.hour).toBe(at);
      expect((yield* Exports.next(db, due + 49 * hour, read))?.hour).toBe(
        at + hour,
      );
    }).pipe(Effect.provide(databases), Effect.orDie),
);

it.effect(
  "MCP counts stay separate by cohort and discard transport identifiers",
  () =>
    Effect.gen(function* () {
      const control = yield* ControlDatabase;
      const db = yield* UsageDatabase;
      const rows = [
        { id: "receipt-one", hour: at, label: "mcp dogfood successful reads" },
        { id: "receipt-two", hour: at, label: "mcp dogfood successful reads" },
        { id: "receipt-three", hour: at, label: "mcp probe successful reads" },
        {
          id: "receipt-four",
          hour: at + hour,
          label: "mcp dogfood failed calls",
        },
      ] as const;
      yield* Exports.record(db, rows);
      yield* Exports.record(db, rows);
      const batch = yield* Exports.next(db, at + hour + 900000, (from) =>
        Exports.totals(control, db, from, [], []),
      );
      expect(batch?.events.map(({ metric, count }) => [metric, count])).toEqual(
        [
          ["mcp dogfood successful reads", 2],
          ["mcp probe successful reads", 1],
        ],
      );
      expect(JSON.stringify(batch)).not.toContain("receipt-");
    }).pipe(Effect.provide(databases), Effect.orDie),
);
