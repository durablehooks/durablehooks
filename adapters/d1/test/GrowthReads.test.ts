/** Directory exclusions and hourly observations across two real SQLite databases. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer } from "effect";
import { sql } from "drizzle-orm";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import * as Growth from "../src/GrowthReads.ts";
import { TestDatabaseWithSignIn, signInSystem } from "./support.ts";
import { UsageTestDatabase } from "./usageSupport.ts";

it.effect(
  "excludes internal and local activity, groups shared environments, and measures exact return days",
  () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      const usage = yield* UsageDatabase;
      const day = 86400000;
      const at = 100 * day;
      expect(yield* Growth.billable(usage, at, at + day)).toBeNull();
      yield* usage.run(
        sql`INSERT INTO usage_daily VALUES ('a',${at},'billable',12500),('b',${at + day},'billable',20000),('a',${at},'requests',1)`,
      );
      expect(yield* Growth.billable(usage, at, at + day)).toBe(12500);
      const email = "Admin@example.test";
      yield* signInSystem.user({ id: "staff", email, at, confirmed: true });
      for (const name of [
        "External",
        "Acme",
        "operator",
        "excluded",
        "grant",
        "ended",
      ]) {
        yield* signInSystem.organization({ name, id: name, at });
      }
      yield* signInSystem.member({
        userId: "staff",
        role: "owner",
        organizationId: "operator",
        at,
      });
      for (const [id, details] of [
        [
          "External",
          {
            subscription: {
              status: "active",
              plan: "pro",
              start: at,
              end: at + day,
            },
          },
        ],
        ["grant", { grant: { plan: "scale", until: at + day } }],
        ["ended", { cycle: 1 }],
      ] as const) {
        yield* db.run(
          sql`INSERT INTO workspace_plans(workspace_id,plan,updated_at,details) VALUES(${id},'free',${at},${JSON.stringify(details)})`,
        );
      }
      const ids = [
        "env_01JDK3V8Q2Z5X7W9B4N6M00001",
        "env_01JDK3V8Q2Z5X7W9B4N6M00002",
        "env_01JDK3V8Q2Z5X7W9B4N6M00003",
      ] as const;
      for (const id of ids) {
        yield* db.run(
          sql`INSERT INTO environments(id,workspace_id,slug,name,created_at,local_to) VALUES(${id},'External',${id},'demo',${at},${id === ids[2] ? "staff" : null})`,
        );
      }
      const canary = "env_01JDK3V8Q2Z5X7W9B4N6M00004";
      yield* db.run(
        sql`INSERT INTO environments(id,workspace_id,slug,name,created_at) VALUES(${canary},'Acme','demo-canary','demo',${at})`,
      );
      const before = yield* Growth.exclusions(db, usage, ["excluded", canary]);
      expect(before.complete).toBe(true);
      const rows = yield* Growth.directory(
        db,
        at,
        [email.toLowerCase()],
        before.workspaces,
      );
      expect(rows.map((r) => r.workspace).sort()).toEqual([
        "External",
        "External",
        "ended",
        "grant",
      ]);
      yield* usage.run(
        sql`INSERT INTO usage_environments(environment_id,workspace_id) VALUES (${canary},'Acme')`,
      );
      yield* db.run(sql`DELETE FROM environments WHERE id=${canary}`);
      const after = yield* Growth.exclusions(db, usage, ["excluded", canary]);
      expect(after.complete).toBe(true);
      expect(
        (yield* Growth.exclusions(db, usage, [canary, "unknown"])).complete,
      ).toBe(false);
      const afterDeletion = yield* Growth.directory(
        db,
        at,
        [email.toLowerCase()],
        after.workspaces,
      );
      expect(afterDeletion.map((r) => r.workspace).sort()).toEqual([
        "External",
        "External",
        "ended",
        "grant",
      ]);
      expect(rows.find((r) => r.workspace === "External")).toMatchObject({
        paid: "pro",
        converted: 1,
      });
      expect(rows.find((r) => r.workspace === "grant")).toMatchObject({
        paid: null,
        converted: 0,
      });
      expect(rows.find((r) => r.workspace === "ended")).toMatchObject({
        paid: null,
        converted: 1,
      });
      for (const [id, n, meter] of [
        [0, -1, "verified_dispatches"],
        [0, 0, "verified_receipts"],
        [0, 1, "verified_dispatches"],
        [0, 1, "verified_recoveries"],
        [1, 8, "verified_receipts"],
        [1, 30, "verified_receipts"],
        [2, 31, "verified_receipts"],
        [1, 31, "delivered"],
      ] as const) {
        yield* usage.run(
          sql`INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES(${ids[id]},${at + n * day},${meter},1,1,0)`,
        );
      }
      expect(
        yield* Growth.activity(usage, rows, at - day, at + 40 * day),
      ).toEqual([
        {
          workspace: "External",
          receipt: at,
          activation: at + day,
          recovered: 1,
          d7: 1,
          d30: 0,
        },
      ]);
    }).pipe(
      Effect.provide(Layer.merge(TestDatabaseWithSignIn, UsageTestDatabase)),
      Effect.orDie,
    ),
);
