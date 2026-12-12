import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { empty } from "@durablehooks/billing/domain/Subscription";
import {
  BillingMail,
  collect,
} from "@durablehooks/billing/application/Collection";
import { Catalog } from "@durablehooks/billing/domain/Plan";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as Subscriptions from "../src/Subscriptions.ts";
import * as Ledger from "../src/BillingLedgerD1.ts";
import { UsageTestDatabase } from "./usageSupport.ts";
import { TestDatabaseWithSignIn, signInSystem } from "./support.ts";

const start = Date.UTC(2026, 11, 11, 10, 13);
const end = Date.UTC(2027, 0, 11, 10, 13);
const workspace = "acme";

it.effect(
  "same-day deltas survive retries and late usage adjusts a frozen period once",
  () =>
    Effect.gen(function* () {
      const db = yield* UsageDatabase;
      const ledger = Ledger.make(db);
      yield* db.run(
        sql`INSERT INTO usage_environments(environment_id,workspace_id) VALUES('deleted','acme')`,
      );
      yield* ledger.remember(workspace, {
        id: "sub",
        plan: "pro",
        start,
        end,
        status: "active",
        cancel: false,
        next: null,
      });
      const window = (yield* ledger.windows(workspace, start))[0]!;
      const hour = Date.UTC(2026, 11, 11, 11);
      const put = (quantity: number) =>
        db.run(
          sql`INSERT OR REPLACE INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES('deleted',${hour},'billable',${quantity},1,0)`,
        );
      yield* put(280000);
      yield* ledger.reserve(window, hour);
      yield* ledger.reserve(window, hour + 1);
      expect(yield* ledger.pending(workspace, "replacement")).toEqual([]);
      const first = yield* ledger.pending(workspace, "sub");
      expect(first.map((x) => x.quantity)).toEqual([30000]);
      yield* put(300000);
      yield* ledger.reserve(window, hour + 3600000);
      expect(
        (yield* ledger.pending(workspace, "sub")).map((x) => x.quantity).sort(),
      ).toEqual([20000, 30000]);
      yield* ledger.sent(first[0]!.id, hour);
      yield* ledger.reserve(window, end + 3 * 3600000);
      yield* put(300100);
      yield* ledger.reserve(window, end + 4 * 3600000);
      expect((yield* ledger.windows(workspace, end))[0]?.closed).toBe(300000);
      expect(
        (yield* ledger.pending(workspace, "sub")).map((x) => x.quantity).sort(),
      ).toEqual([100, 20000]);
      yield* ledger.close(window, end + 5 * 3600000);
      expect((yield* ledger.windows(workspace, end))[0]?.closed).toBe(300000);
    }).pipe(Effect.provide(UsageTestDatabase), Effect.orDie),
);

it.effect(
  "a mid-hour downgrade bills each hour once at the rate of the period it started in",
  () =>
    Effect.gen(function* () {
      const db = yield* UsageDatabase;
      const ledger = Ledger.make(db);
      const subscription = {
        id: "sub",
        start,
        end,
        status: "active",
        cancel: false,
        next: null,
      } as const;
      yield* ledger.remember(workspace, { ...subscription, plan: "scale" });
      const last = Date.UTC(2027, 0, 11, 10);
      const first = Date.UTC(2027, 0, 11, 11);
      yield* db.run(
        sql`INSERT INTO usage_environments(environment_id,workspace_id) VALUES('env','acme')`,
      );
      yield* db.run(
        sql`INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES('env',${last},'billable',3100000,1,0)`,
      );
      const current = (yield* ledger.windows(workspace, last))[0]!;
      yield* ledger.reserve(current, last);
      yield* ledger.remember(workspace, {
        ...subscription,
        plan: "pro",
        start: end,
        end: Date.UTC(2027, 1, 11, 10, 13),
      });
      yield* db.run(
        sql`INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES('env',${first},'billable',275000,1,0)`,
      );
      for (const window of yield* ledger.windows(workspace, first))
        yield* ledger.reserve(window, first);
      const pending = yield* ledger.pending(workspace, "sub");
      expect(pending.map(({ plan, quantity }) => [plan, quantity])).toEqual([
        ["scale", 100000],
        ["pro", 25000],
      ]);
    }).pipe(Effect.provide(UsageTestDatabase), Effect.orDie),
);

it.effect(
  "an old plan write loses, expiring a grant restores Free and notices go only once to confirmed owners",
  () =>
    Effect.gen(function* () {
      const repo = Subscriptions.make(yield* ControlDatabase);
      const db = yield* UsageDatabase;
      const ledger = Ledger.make(db);
      yield* TestClock.setTime(start);
      yield* signInSystem.organization({
        id: workspace,
        name: "Acme",
        at: start,
      });
      for (const id of ["owner", "admin", "unconfirmed"]) {
        yield* signInSystem.user({
          id,
          email: id + "@example.test",
          confirmed: id !== "unconfirmed",
          at: start,
        });
        yield* signInSystem.member({
          userId: id,
          role: id === "admin" ? "admin" : "owner",
          organizationId: workspace,
          at: start,
        });
      }
      const account = yield* repo.read(workspace);
      expect(
        yield* repo.save(
          account,
          { ...empty, grant: { plan: "scale", until: start + 1000 } },
          start,
        ),
      ).toBe(true);
      expect(yield* repo.save(account, empty, start)).toBe(false);
      yield* db.run(
        sql`INSERT INTO usage_environments(environment_id,workspace_id) VALUES('env','acme')`,
      );
      yield* db.run(
        sql`INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES('env',${Date.UTC(2026, 11, 11, 9)},'billable',8000,1,0)`,
      );
      const mails: string[] = [];
      const run = collect({
        repo,
        ledger,
        provider: undefined,
        catalog: Catalog.standard,
        tell: () => Effect.void,
        mail: BillingMail.of({
          send: (address, subject) =>
            Effect.sync(() => {
              mails.push(address + " " + subject);
            }),
        }),
      });
      yield* run(workspace);
      expect(mails).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(yield* repo.due(start + 1000)).toContain(workspace);
      yield* run(workspace);
      yield* run(workspace);
      expect((yield* repo.read(workspace)).plan).toBe("free");
      yield* db.run(sql`UPDATE usage_hourly SET quantity=10000`);
      yield* run(workspace);
      yield* run(workspace);
      expect(mails).toEqual([
        "owner@example.test Durablehooks usage reached 80%",
        "owner@example.test Durablehooks usage reached 100%",
      ]);
    }).pipe(
      Effect.provide(Layer.merge(UsageTestDatabase, TestDatabaseWithSignIn)),
      Effect.orDie,
    ),
);

it.effect(
  "an old collection cannot reserve usage from the hour of cancellation",
  () =>
    Effect.gen(function* () {
      const db = yield* UsageDatabase;
      const ledger = Ledger.make(db);
      yield* ledger.remember(workspace, {
        id: "sub",
        plan: "pro",
        start,
        end,
        status: "active",
        cancel: false,
        next: null,
      });
      const stale = (yield* ledger.windows(workspace, start))[0]!;
      const hour = Date.UTC(2026, 11, 11, 11);
      yield* ledger.close(stale, hour + 1200000);
      yield* db.run(
        sql`INSERT INTO usage_environments(environment_id,workspace_id) VALUES('env','acme')`,
      );
      yield* db.run(
        sql`INSERT INTO usage_hourly(environment_id,hour,meter,quantity,version,updated_at) VALUES('env',${hour},'billable',280000,1,0)`,
      );
      yield* ledger.reserve(stale, hour + 1800000);
      expect(yield* ledger.pending(workspace, "sub")).toEqual([]);
    }).pipe(Effect.provide(UsageTestDatabase), Effect.orDie),
);

it.effect(
  "one sweep can page past fifty new workspaces before any message settles",
  () =>
    Effect.gen(function* () {
      const repo = Subscriptions.make(yield* ControlDatabase);
      for (let n = 0; n < 55; n++)
        yield* signInSystem.organization({
          id: "o" + n,
          name: "Workspace " + n,
          at: start,
        });
      const first = yield* repo.due(start);
      const second = yield* repo.due(start, first.at(-1));
      expect(first.length).toBe(50);
      expect(second.length).toBe(5);
      expect(new Set([...first, ...second]).size).toBe(55);
    }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);
