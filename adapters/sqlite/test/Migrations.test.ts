/**
 * A database that was in use before a migration keeps working after it.
 * Each environment migrates itself when it is next opened, with whatever
 * rows it has, so a migration is tested against a row written before it.
 */
import { afterAll, describe, expect } from "bun:test";
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import { RequestRepository } from "@durablehooks/delivery/application/RequestRepository";
import * as DeliveryIds from "@durablehooks/delivery/domain/DeliveryId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import * as RequestIds from "@durablehooks/delivery/domain/RequestId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as SearchQuery from "@durablehooks/delivery/domain/SearchQuery";
import { it } from "@durablehooks/testing/it";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { type SQL, sql as drizzleSql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option } from "effect";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/Database.ts";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
import * as IssueRepositorySqlite from "../src/IssueRepositorySqlite.ts";
import * as IssueRows from "../src/IssueRows.ts";
import * as MeterRepositorySqlite from "../src/MeterRepositorySqlite.ts";
import * as RequestRepositorySqlite from "../src/RequestRepositorySqlite.ts";
import * as SecretRepositorySqlite from "../src/SecretRepositorySqlite.ts";
import { migrationsFolder } from "../src/migrations.ts";
import { relations } from "../src/schema.ts";

/** The committed migrations up to, and not including, the one named. */
const migrationsBefore = (name: string) => {
  const folder = mkdtempSync(join(tmpdir(), "durablehooks-migrations-"));
  for (const entry of readdirSync(migrationsFolder).sort()) {
    if (entry.endsWith(name)) break;
    cpSync(join(migrationsFolder, entry), join(folder, entry), {
      recursive: true,
    });
  }
  return folder;
};

const beforeClaims = migrationsBefore("_delivery_claims");
const before = migrationsBefore("_delivery_timeout");
const beforeReads = migrationsBefore("_dashboard_reads");
const beforeVia = migrationsBefore("_delivery_via");
const beforeRetries = migrationsBefore("_retries");
const beforeUsage = migrationsBefore("_usage");
const beforeSentAt = migrationsBefore("_usage_sent_at");
const beforeVerification = migrationsBefore("_verification");
const beforeSourceVerdicts = migrationsBefore("_source_verdicts");
const beforeEventType = migrationsBefore("_event_type");
afterAll(() => {
  rmSync(beforeClaims, { recursive: true, force: true });
  rmSync(beforeEventType, { recursive: true, force: true });
  rmSync(beforeSourceVerdicts, { recursive: true, force: true });
  rmSync(beforeVerification, { recursive: true, force: true });
  rmSync(beforeUsage, { recursive: true, force: true });
  rmSync(beforeSentAt, { recursive: true, force: true });
  rmSync(before, { recursive: true, force: true });
  rmSync(beforeReads, { recursive: true, force: true });
  rmSync(beforeVia, { recursive: true, force: true });
  rmSync(beforeRetries, { recursive: true, force: true });
});

/**
 * 2000 deliveries, a third of them settled, one in a hundred for a machine;
 * the pending ones fall due latest first, so `id` order is not `due_at`
 * order.
 */
const manyDeliveries = Effect.gen(function* () {
  const sql = yield* SqliteClient.SqliteClient;
  yield* sql`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
    INSERT INTO deliveries
      (id, environment_id, request_id, destination, url, via, status, created_at,
       completed_at, attempt_count, due_at)
    SELECT printf('dlv_%05d', i), 'env', 'req', 'app', 'http://x',
           CASE WHEN i % 100 = 0 THEN 'listen' ELSE 'dispatch' END,
           CASE WHEN i % 3 = 0 THEN 'delivered' ELSE 'pending' END, i,
           CASE WHEN i % 3 = 0 THEN i ELSE NULL END,
           CASE WHEN i % 3 = 0 THEN 1 ELSE 0 END,
           CASE WHEN i % 3 = 0 THEN NULL ELSE 3000 - i END
    FROM n
  `;
});

/** The plan SQLite makes for a statement, one line per step. */
const planOf = (db: Database["Service"], statement: SQL) =>
  Effect.map(
    db.all<{ detail: string }>(drizzleSql`EXPLAIN QUERY PLAN ${statement}`),
    (rows) => rows.map((row) => row.detail),
  );

const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

describe("Migrations", () => {
  it.effect(
    "an in-flight legacy listener keeps its lease and cannot be mistaken for a fresh delivery",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeClaims });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
        INSERT INTO deliveries
          (id, environment_id, request_id, destination, url, via, status, created_at, due_at, claimed_until)
        VALUES
          (${deliveryId}, 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'req_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
           'app', 'http://localhost:3000/hooks', 'listen', 'pending', 1764158400000, 1764158490000, 1764158490000)
      `;
        yield* migrate(db, { migrationsFolder });
        const stored = yield* Effect.flatMap(DeliveryRepository, (repository) =>
          repository.findWithClaim(deliveryId),
        ).pipe(
          Effect.provide(
            DeliveryRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );
        const { delivery, lastClaim } = Option.getOrThrow(stored);
        expect(lastClaim).toBeNull();
        expect(delivery.claimedUntil).toEqual(
          DateTime.makeUnsafe(1764158490000),
        );
        expect(delivery.isTakeable(DateTime.makeUnsafe(1764158489999))).toBe(
          false,
        );
        expect(delivery.isTakeable(DateTime.makeUnsafe(1764158490000))).toBe(
          true,
        );
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a delivery stored before destinations had a timeout has 30 seconds",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: before });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, status, created_at, due_at)
          VALUES
            (${deliveryId}, 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'req_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'app', 'http://localhost:3000/hooks', 'pending', 1764158400000, 1764158430000)
        `;

        const columnsBefore = yield* sql<{ name: string }>`
          SELECT name FROM pragma_table_info('deliveries')
        `;

        yield* migrate(db, { migrationsFolder });
        const found = yield* Effect.gen(function* () {
          const repository = yield* DeliveryRepository;
          return yield* repository.findById(deliveryId);
        }).pipe(
          Effect.provide(
            DeliveryRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        expect(columnsBefore.map((column) => column.name)).not.toContain(
          "timeout_seconds",
        );
        const delivery = Option.getOrThrow(found);
        expect(delivery.timeoutSeconds).toBe(30);
        expect(delivery.url).toBe("http://localhost:3000/hooks");
        expect(delivery.status).toBe("pending");
        expect(delivery.via).toBe("dispatch");
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a delivery stored before a machine could send one goes through the dispatcher",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeVia });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, timeout_seconds, status, created_at, due_at)
          VALUES
            (${deliveryId}, 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'req_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'app', 'http://localhost:3000/hooks', 5, 'pending', 1764158400000, 1764158430000)
        `;
        const columnsBefore = yield* sql<{ name: string }>`
          SELECT name FROM pragma_table_info('deliveries')
        `;

        yield* migrate(db, { migrationsFolder });
        const found = yield* Effect.gen(function* () {
          const repository = yield* DeliveryRepository;
          return yield* repository.findById(deliveryId);
        }).pipe(
          Effect.provide(
            DeliveryRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        expect(columnsBefore.map((column) => column.name)).not.toContain("via");
        const delivery = Option.getOrThrow(found);
        expect(delivery.via).toBe("dispatch");
        expect(delivery.timeoutSeconds).toBe(5);
        expect(delivery.status).toBe("pending");
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a delivery stored before retries was ready when it was created, and its attempts say nowhere",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeRetries });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, status, created_at, completed_at, due_at, attempt_count)
          VALUES
            (${deliveryId}, 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'req_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'app', 'http://localhost:3000/hooks', 'failed', 1764158400000, 1764158401012, NULL, 1)
        `;
        yield* sql`
          INSERT INTO attempts
            (id, delivery_id, number, started_at, duration_millis, outcome)
          VALUES
            ('att_01JDK3V8Q2Z5X7W9B4N6M0R1TC', ${deliveryId}, 1, 1764158401000, 12,
             '{"_tag":"Unreachable","reason":"connection refused"}')
        `;
        const columnsBefore = yield* sql<{ name: string }>`
          SELECT name FROM pragma_table_info('deliveries')
        `;

        yield* migrate(db, { migrationsFolder });
        const { found, attempts } = yield* Effect.gen(function* () {
          const repository = yield* DeliveryRepository;
          return {
            found: yield* repository.findById(deliveryId),
            attempts: yield* repository.attemptsOf(deliveryId),
          };
        }).pipe(
          Effect.provide(
            DeliveryRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        expect(columnsBefore.map((column) => column.name)).not.toContain(
          "ready_at",
        );
        const delivery = Option.getOrThrow(found);
        expect(delivery.readyAt).toEqual(delivery.createdAt);
        expect(delivery.retries).toBe(0);
        expect(delivery.status).toBe("failed");
        expect(attempts.map((attempt) => attempt.url)).toEqual([null]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the index of deliveries waiting for a machine serves a query that writes its condition",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, via, status, created_at, due_at)
          SELECT printf('dlv_%05d', i), 'env', 'req', 'app', 'http://x',
                 CASE WHEN i % 100 = 0 THEN 'listen' ELSE 'dispatch' END,
                 CASE WHEN i % 3 = 0 THEN 'delivered' ELSE 'pending' END, i, i
          FROM n
        `;
        // Without statistics SQLite cannot tell this partial index is the
        // smaller, and may read another instead: what this shows is that
        // the condition, written out, lets it use the index at all.
        yield* sql`ANALYZE`;

        const plan = yield* sql<{ detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT id FROM deliveries
          WHERE status = 'pending' AND via = 'listen'
          ORDER BY id LIMIT 1
        `;

        expect(plan.map((row) => row.detail).join("\n")).toContain(
          "deliveries_pending_listen_id",
        );
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect(
    "a machine's take reads the index of deliveries waiting for a machine, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, via, status, created_at, due_at)
          SELECT printf('dlv_%05d', i), 'env', 'req', 'app', 'http://x',
                 CASE WHEN i % 100 = 0 THEN 'listen' ELSE 'dispatch' END,
                 CASE WHEN i % 3 = 0 THEN 'delivered' ELSE 'pending' END, i, i
          FROM n
        `;
        // No ANALYZE, as in every environment's database: nothing gathers
        // statistics there. The plan is of the very statement the
        // repository runs.
        const query = DeliveryRepositorySqlite.oldestForMachineQuery(
          db,
          DateTime.makeUnsafe(0),
        );
        const plan = yield* db.all<{ detail: string }>(
          drizzleSql`EXPLAIN QUERY PLAN ${query.getSQL()}`,
        );
        const found = yield* query;
        const details = plan.map((row) => row.detail);

        expect(details).toContain(
          "SCAN deliveries USING INDEX deliveries_pending_listen_id",
        );
        expect(details.join("\n")).not.toContain("deliveries_pending_due_at");
        expect(details.join("\n")).not.toMatch(/SCAN deliveries$/m);
        // The oldest pending one for a machine.
        expect(found.map((row) => row.id)).toEqual(["dlv_00100"]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "resuming reads only the index of deliveries waiting for a machine, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, via, status, created_at, due_at)
          SELECT printf('dlv_%05d', i), 'env', 'req', 'app', 'http://x',
                 CASE WHEN i % 100 = 0 THEN 'listen' ELSE 'dispatch' END,
                 CASE WHEN i % 3 = 0 THEN 'delivered' ELSE 'pending' END, i, i
          FROM n
        `;
        const query = DeliveryRepositorySqlite.pendingForMachineQuery(db);
        const plan = yield* planOf(db, query.getSQL());
        const found = yield* query;

        expect(plan.join("\n")).toContain("deliveries_pending_listen_id");
        expect(plan.join("\n")).not.toContain("deliveries_pending_due_at");
        expect(plan.join("\n")).not.toMatch(/SCAN deliveries$/m);
        // Every pending one for a machine, oldest first.
        expect(found.map((row) => row.id)).toEqual([
          "dlv_00100",
          "dlv_00200",
          "dlv_00400",
          "dlv_00500",
          "dlv_00700",
          "dlv_00800",
          "dlv_01000",
          "dlv_01100",
          "dlv_01300",
          "dlv_01400",
          "dlv_01600",
          "dlv_01700",
          "dlv_01900",
          "dlv_02000",
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "lists narrowed to a delivery's state read the partial index of that state, or the primary key for delivered ones, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 3000 requests, a delivery each: nearly all delivered, one in a
        // hundred failed, one in seven hundred cancelled, the newest twenty
        // pending, and one in five hundred pending long after it was made,
        // retrying.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/stripe', '', 'stripe',
                 '{}', 0, 1, x''
          FROM n
        `;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
          INSERT INTO deliveries
            (id, environment_id, request_id, source, destination, url, via,
             status, created_at, due_at)
          SELECT printf('dlv_%05d', i), 'env', printf('req_%05d', i), 'stripe',
                 CASE WHEN i % 2 = 0 THEN 'app' ELSE 'crm' END, 'http://x',
                 'dispatch',
                 CASE WHEN i > 2980 OR i % 500 = 1 THEN 'pending'
                      WHEN i % 100 = 0 THEN 'failed'
                      WHEN i % 700 = 7 THEN 'cancelled'
                      ELSE 'delivered' END,
                 i,
                 CASE WHEN i > 2980 OR i % 500 = 1 THEN 10000 - i ELSE NULL END
          FROM n
        `;

        const deliveriesIn = (
          status: "pending" | "failed" | "delivered" | "cancelled",
          before?: string,
        ) =>
          DeliveryRepositorySqlite.listQuery(db, {
            limit: 3,
            before: before as DeliveryId | undefined,
            notBefore: undefined,
            status,
            destination: undefined,
          });
        const requestsWith = (
          deliveries: "pending" | "failed",
          before?: string,
        ) =>
          RequestRepositorySqlite.listQuery(db, {
            limit: 3,
            before: before as RequestId | undefined,
            notBefore: undefined,
            source: undefined,
            deliveries,
            verification: undefined,
          });
        const planIn = (query: { getSQL: () => SQL }) =>
          Effect.map(planOf(db, query.getSQL()), (plan) => plan.join("\n"));
        const ids = (rows: ReadonlyArray<{ readonly id: string }>) =>
          rows.map((row) => row.id);

        const plans = {
          failed: yield* planIn(deliveriesIn("failed")),
          pending: yield* planIn(deliveriesIn("pending")),
          delivered: yield* planIn(deliveriesIn("delivered")),
          cancelled: yield* planIn(deliveriesIn("cancelled")),
          requestsFailed: yield* planIn(requestsWith("failed")),
          requestsPending: yield* planIn(requestsWith("pending")),
        };

        expect(plans.failed).toContain("deliveries_failed_id");
        expect(plans.cancelled).toContain("deliveries_cancelled_id");
        expect(plans.requestsFailed).toContain("deliveries_failed_request_id");
        // In `id` order already: no sort of every failed delivery.
        for (const plan of [
          plans.failed,
          plans.cancelled,
          plans.requestsFailed,
        ]) {
          expect(plan).not.toContain("TEMP B-TREE");
        }
        // Every pending one is read and sorted: the partial index holds
        // only those, so a page reads them and none settled.
        expect(plans.pending).toContain("deliveries_pending_due_at");
        expect(plans.requestsPending).toContain("deliveries_pending_due_at");
        // Delivered ones by the primary key, from the newest down.
        expect(plans.delivered).toMatch(/sqlite_autoindex_deliveries_1/);
        expect(plans.delivered).not.toContain("TEMP B-TREE");
        for (const plan of Object.values(plans)) {
          expect(plan).not.toContain("deliveries_request_id");
          expect(plan).not.toMatch(/SCAN deliveries$/m);
        }

        expect(ids(yield* deliveriesIn("failed"))).toEqual([
          "dlv_02900",
          "dlv_02800",
          "dlv_02700",
        ]);
        expect(ids(yield* deliveriesIn("pending"))).toEqual([
          "dlv_03000",
          "dlv_02999",
          "dlv_02998",
        ]);
        expect(ids(yield* deliveriesIn("pending", "dlv_02981"))).toEqual([
          "dlv_02501",
          "dlv_02001",
          "dlv_01501",
        ]);
        expect(ids(yield* deliveriesIn("cancelled"))).toEqual([
          "dlv_02807",
          "dlv_02107",
          "dlv_01407",
        ]);
        expect(ids(yield* deliveriesIn("delivered"))).toEqual([
          "dlv_02980",
          "dlv_02979",
          "dlv_02978",
        ]);
        expect(ids(yield* requestsWith("failed", "req_02800"))).toEqual([
          "req_02700",
          "req_02600",
          "req_02500",
        ]);
        expect(ids(yield* requestsWith("pending", "req_02981"))).toEqual([
          "req_02501",
          "req_02001",
          "req_01501",
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the sweep reads the index of pending deliveries by due time, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        yield* manyDeliveries;

        // Due at 1000 (the newest pending one) up to 1004.
        const query = DeliveryRepositorySqlite.dueQuery(db, {
          now: DateTime.makeUnsafe(1004),
          limit: 3,
        });
        const plan = yield* planOf(db, query.getSQL());
        const found = yield* query;

        expect(plan).toContain(
          "SEARCH deliveries USING INDEX deliveries_pending_due_at (due_at<?)",
        );
        expect(plan.join("\n")).not.toMatch(/SCAN deliveries$/m);
        // The longest overdue first, settled ones (1998) left out.
        expect(found.map((row) => [row.id, row.dueAt])).toEqual([
          ["dlv_02000", 1000],
          ["dlv_01999", 1001],
          ["dlv_01997", 1003],
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the overview counts pending and retrying deliveries off the index of pending ones, and reads each destination's last attempt by primary keys, or by its own indexes, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 2000 deliveries to two destinations: a third settled, of the
        // pending ones every other tried (retrying, ready at 5000 - i),
        // and an attempt for every delivery tried.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, via, status,
             created_at, ready_at, attempt_count, due_at)
          SELECT printf('dlv_01JDK3V8Q2Z5X7W9B4N%07d', i), 'env', 'req',
                 CASE WHEN i % 2 = 0 THEN 'app' ELSE 'crm' END, 'http://x',
                 'dispatch',
                 CASE WHEN i % 3 = 0 THEN 'delivered' ELSE 'pending' END, i,
                 5000 - i,
                 CASE WHEN i % 3 = 0 OR i % 4 < 2 THEN 1 ELSE 0 END,
                 CASE WHEN i % 3 = 0 THEN NULL ELSE 5000 - i END
          FROM n
        `;
        yield* sql`
          INSERT INTO attempts
            (id, delivery_id, number, started_at, duration_millis, outcome)
          SELECT printf('att_01JDK3V8Q2Z5X7W9B4N%07d', created_at), id, 1,
                 created_at, 7,
                 '{"_tag":"Unreachable","reason":"refused"}'
          FROM deliveries WHERE attempt_count > 0
        `;

        const pendingPlan = yield* planOf(
          db,
          DeliveryRepositorySqlite.pendingStatement(1000),
        );
        const beyondPlan = yield* planOf(
          db,
          DeliveryRepositorySqlite.pendingBeyondStatement(1000),
        );
        const lastQuery = DeliveryRepositorySqlite.lastAttemptQuery(db, "app");
        const lastPlan = yield* planOf(db, lastQuery.getSQL());
        const latestQuery = DeliveryRepositorySqlite.latestAttemptQuery(
          db,
          "app",
        );
        const latestPlan = yield* planOf(db, latestQuery.getSQL());

        for (const plan of [pendingPlan, beyondPlan]) {
          expect(plan.join("\n")).toContain("deliveries_pending_due_at");
          expect(plan.join("\n")).not.toContain("deliveries_status_");
          expect(plan.join("\n")).not.toMatch(/SCAN deliveries$/m);
        }
        expect(lastPlan.join("\n")).toContain("deliveries_destination_id");
        expect(lastPlan.join("\n")).toContain("attempts_delivery_id");
        expect(lastPlan.join("\n")).not.toMatch(/SCAN (deliveries|attempts)$/m);
        expect(latestPlan.join("\n")).toMatch(
          /SEARCH destination_attempts USING INDEX sqlite_autoindex_destination_attempts_1/,
        );
        expect(latestPlan.join("\n")).toMatch(
          /SEARCH attempts USING INDEX sqlite_autoindex_attempts_1/,
        );
        expect(latestPlan.join("\n")).not.toMatch(/SCAN /);

        const repository = yield* Effect.provide(
          Effect.gen(function* () {
            return yield* DeliveryRepository;
          }),
          DeliveryRepositorySqlite.layer.pipe(
            Layer.provide(Layer.succeed(Database, db)),
          ),
        );
        const all = yield* repository.pendingByDestination(2000);
        expect(all.more).toBe(false);
        // Pending: i % 3 != 0; and tried: i % 4 in {0, 1}.
        const pending = (even: boolean) =>
          Array.from({ length: 2000 }, (_, at) => at + 1).filter(
            (i) => i % 3 !== 0 && (i % 2 === 0) === even,
          );
        const retrying = (even: boolean) =>
          pending(even).filter((i) => i % 4 < 2);
        expect(
          all.rows.map((row) => [
            row.destination,
            row.source,
            row.pending,
            row.retrying,
            row.nextAttemptAt === null
              ? null
              : DateTime.toEpochMillis(row.nextAttemptAt),
          ]),
        ).toEqual([
          [
            "app",
            null,
            pending(true).length,
            retrying(true).length,
            5000 - Math.max(...retrying(true)),
          ],
          [
            "crm",
            null,
            pending(false).length,
            retrying(false).length,
            5000 - Math.max(...retrying(false)),
          ],
        ]);
        const capped = yield* repository.pendingByDestination(10);
        expect(capped.more).toBe(true);
        // None of these attempts was recorded through the repository, so
        // none is in destination_attempts: the newest delivery to app that
        // was tried stands in, 2000, pending and tried (2000 % 4 = 0).
        const last = yield* repository.lastAttemptTo("app");
        expect(last.pipe(Option.map((attempt) => attempt.deliveryId))).toEqual(
          Option.some(DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N0002000")),
        );
        expect(Option.isNone(yield* repository.lastAttemptTo("nowhere"))).toBe(
          true,
        );
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "what is failed still is not known when more failed in the window than read, whenever they were created",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        const since = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
        const millis = (time: string) =>
          DateTime.toEpochMillis(DateTime.makeUnsafe(`2026-11-26T${time}Z`));
        /**
         * `count` failed deliveries to `destination`, made at `created` and
         * failed for good at `completed`, their ids as ones made then.
         */
        const failed = (
          count: number,
          destination: string,
          created: string,
          completed: string,
        ) => {
          const prefix = DeliveryIds.floor(
            DateTime.makeUnsafe(`2026-11-26T${created}Z`),
          ).slice(0, -4);
          return sql`
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
            INSERT INTO deliveries
              (id, environment_id, request_id, destination, source, url, via,
               status, created_at, completed_at, attempt_count)
            SELECT ${prefix} || printf('%04d', i), 'env', 'req', ${destination},
              'orders', 'http://x', 'dispatch', 'failed', ${millis(created)},
              ${millis(completed)}, 4
            FROM n
          `;
        };
        const repository = yield* Effect.provide(
          Effect.gen(function* () {
            return yield* DeliveryRepository;
          }),
          DeliveryRepositorySqlite.layer.pipe(
            Layer.provide(Layer.succeed(Database, db)),
          ),
        );
        const read = Effect.map(
          repository.failedByDestination({ since, limit: 1000 }),
          ({ rows, more }) => ({
            failed: rows.reduce((sum, row) => sum + row.failed, 0),
            more,
          }),
        );

        // A quiet window after 1500 failed before it: none failed in it,
        // and that is known.
        yield* failed(1500, "app", "10:00:00", "10:30:00");
        expect(yield* read).toEqual({ failed: 0, more: false });

        // 1500 more, made before the window and out of retries in it: more
        // failed in the window than are read, so the count is not known,
        // and never 1000 of 1500. The first thousand of them are known.
        yield* failed(1000, "crm", "11:00:00", "12:10:00");
        expect(yield* read).toEqual({ failed: 1000, more: false });
        yield* failed(500, "crm", "11:30:00", "12:20:00");
        expect((yield* read).more).toBe(true);
        // Read off the index from the window's start, past none of the
        // 1500 that failed before it.
        expect(
          (yield* planOf(
            db,
            DeliveryRepositorySqlite.failedStatement(
              DateTime.toEpochMillis(since),
              1001,
            ),
          )).join("\n"),
        ).toContain(
          "SEARCH deliveries USING COVERING INDEX deliveries_failed_completed_at (completed_at>?)",
        );
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the overview counts what is failed still off the index of failed deliveries, reading no more than its limit",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        const since = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
        const at = (time: string) => DateTime.makeUnsafe(`2026-11-26T${time}Z`);
        /** A delivery made at `created`, its id as one made then. */
        const delivery = (
          n: number,
          destination: string,
          created: string,
          status: "failed" | "delivered",
          completed: string,
        ) => {
          const id = `${DeliveryIds.floor(at(created)).slice(0, -4)}${String(n).padStart(4, "0")}`;
          return sql`
            INSERT INTO deliveries
              (id, environment_id, request_id, destination, url, via, status,
               created_at, completed_at, attempt_count)
            VALUES (${id}, 'env', 'req', ${destination}, 'http://x', 'dispatch',
              ${status}, ${DateTime.toEpochMillis(at(created))},
              ${DateTime.toEpochMillis(at(completed))}, 1)
          `;
        };
        // Failed before the window: history the window does not count.
        yield* delivery(1, "app", "11:00:00", "failed", "11:05:00");
        // Made before the window, replayed in it and failed again.
        yield* delivery(2, "app", "11:30:00", "failed", "12:10:00");
        yield* delivery(3, "app", "12:01:00", "failed", "12:02:00");
        yield* delivery(4, "crm", "12:03:00", "failed", "12:04:00");
        // Failed, then replayed and delivered: not failed now.
        yield* delivery(5, "app", "12:05:00", "delivered", "12:20:00");
        yield* delivery(6, "app", "12:06:00", "failed", "12:07:00");

        const plan = (yield* planOf(
          db,
          DeliveryRepositorySqlite.failedStatement(
            DateTime.toEpochMillis(since),
            1001,
          ),
        )).join("\n");
        // The window's failed deliveries off the index alone, from `since`
        // on: never the table, nor the failed ones by id.
        expect(plan).toContain(
          "COVERING INDEX deliveries_failed_completed_at (completed_at>?)",
        );
        expect(plan).not.toMatch(/SCAN deliveries\b/);
        expect(plan).not.toContain("deliveries_failed_id");

        const repository = yield* Effect.provide(
          Effect.gen(function* () {
            return yield* DeliveryRepository;
          }),
          DeliveryRepositorySqlite.layer.pipe(
            Layer.provide(Layer.succeed(Database, db)),
          ),
        );
        const counted = (limit: number) =>
          Effect.map(
            repository.failedByDestination({ since, limit }),
            ({ rows, more }) => ({
              rows: [...rows]
                .sort((a, b) => a.destination.localeCompare(b.destination))
                .map((row) => [row.destination, row.source, row.failed]),
              more,
            }),
          );
        // Four failed in the window and are failed now, the one made before
        // it among them.
        const all = {
          rows: [
            ["app", null, 3],
            ["crm", null, 1],
          ],
          more: false,
        };
        expect(yield* counted(10)).toEqual(all);
        expect(yield* counted(4)).toEqual(all);
        // More failed in the window than read: no count is known, not even
        // crm's, which was.
        expect(yield* counted(3)).toEqual({ rows: [], more: true });
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the next due time is read off the index of pending deliveries, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        yield* manyDeliveries;

        const plan = yield* planOf(
          db,
          DeliveryRepositorySqlite.nextDueStatement,
        );
        const next = yield* Effect.gen(function* () {
          const repository = yield* DeliveryRepository;
          return yield* repository.nextDue;
        }).pipe(
          Effect.provide(
            DeliveryRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        expect(plan).toEqual([
          "SEARCH deliveries USING COVERING INDEX deliveries_pending_due_at",
        ]);
        expect(next.pipe(Option.map(DateTime.toEpochMillis))).toEqual(
          Option.some(1000),
        );
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "deliveries and requests stored before the dashboard's reads are counted and listed as if they had been made after",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeReads });
        const sql = yield* SqliteClient.SqliteClient;
        // Slot 1764158400000 (12:00), and a second request in the next one.
        yield* sql`
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, headers, body_size, body)
          VALUES
            ('req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             1764158400000, 'POST', '/stripe', '', '{}', 0, x''),
            ('req_01JDK3V8Q2Z5X7W9B4N6M0R1TB', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             1764158700000, 'POST', '/nowhere', '', '{}', 0, x'')
        `;
        yield* sql`
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, timeout_seconds,
             status, created_at, completed_at, response_status, due_at)
          VALUES
            ('dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'billing', 'http://x', 30,
             'delivered', 1764158400000, 1764158401000, 200, NULL),
            ('dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TB', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'audit', 'http://x', 5,
             'failed', 1764158400000, 1764158405000, NULL, NULL),
            ('dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'app', 'http://x', 30,
             'pending', 1764158400000, NULL, NULL, 1764158430000)
        `;
        yield* sql`
          INSERT INTO attempts
            (id, delivery_id, number, started_at, duration_millis, outcome)
          VALUES
            ('att_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 1,
             1764158400500, 120,
             '{"_tag":"Responded","status":200,"contentType":null,"bodyExcerpt":""}'),
            ('att_01JDK3V8Q2Z5X7W9B4N6M0R1TB', 'dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TB', 1,
             1764158400000, 5000, '{"_tag":"TimedOut","afterMillis":5000}')
        `;

        yield* migrate(db, { migrationsFolder });
        const requests = yield* sql<{ id: string; deliveryCount: number }>`
          SELECT id, delivery_count AS deliveryCount FROM requests ORDER BY id
        `;
        const requestStats = yield* sql`
          SELECT slot, source, received FROM request_stats ORDER BY slot
        `;
        const deliveryStats = yield* sql`
          SELECT slot, source, destination, delivered, failed
          FROM delivery_stats ORDER BY destination
        `;
        const read = yield* Effect.gen(function* () {
          const repository = yield* DeliveryRepository;
          const requestRepository = yield* RequestRepository;
          return {
            deliveries: yield* repository.ofRequest(
              RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TA"),
            ),
            failed: yield* requestRepository.list({
              limit: 10,
              before: undefined,
              notBefore: undefined,
              source: undefined,
              deliveries: "failed",
              verification: undefined,
            }),
            unrouted: yield* requestRepository.list({
              limit: 10,
              before: undefined,
              notBefore: undefined,
              source: undefined,
              deliveries: "none",
              verification: undefined,
            }),
          };
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              DeliveryRepositorySqlite.layer,
              RequestRepositorySqlite.layer,
            ).pipe(Layer.provide(Layer.succeed(Database, db))),
          ),
        );

        expect(requests).toEqual([
          { id: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TA", deliveryCount: 3 },
          { id: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TB", deliveryCount: 0 },
        ]);
        expect(
          read.deliveries.map((delivery) => [
            delivery.destination,
            delivery.attemptCount,
            delivery.lastOutcome,
            delivery.lastDurationMillis,
          ]),
        ).toEqual([
          ["billing", 1, "Responded", 120],
          ["audit", 1, "TimedOut", 5000],
          ["app", 0, null, null],
        ]);
        expect(read.failed.map((request): string => request.id)).toEqual([
          "req_01JDK3V8Q2Z5X7W9B4N6M0R1TA",
        ]);
        expect(read.unrouted.map((request): string => request.id)).toEqual([
          "req_01JDK3V8Q2Z5X7W9B4N6M0R1TB",
        ]);
        // Counted without a source: none was recorded before.
        expect(requestStats).toEqual([
          { slot: 1764158400000, source: "", received: 1 },
          { slot: 1764158700000, source: "", received: 1 },
        ]);
        expect(deliveryStats).toEqual([
          {
            slot: 1764158400000,
            source: "",
            destination: "audit",
            delivered: 0,
            failed: 1,
          },
          {
            slot: 1764158400000,
            source: "",
            destination: "billing",
            delivered: 1,
            failed: 0,
          },
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect(
    "the meter is filled from the chart's slots an environment already has, by the hour",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeUsage });
        const sql = yield* SqliteClient.SqliteClient;
        // 12:00 and 12:55 are one hour, 13:05 the next; two sources and
        // two destinations in the first.
        yield* sql`
          INSERT INTO request_stats (slot, source, received) VALUES
            (1764504000000, 'stripe', 3),
            (1764504000000, '', 1),
            (1764507300000, 'clerk', 2),
            (1764507900000, 'stripe', 4)
        `;
        yield* sql`
          INSERT INTO delivery_stats (slot, source, destination, delivered, failed, retried) VALUES
            (1764504000000, 'stripe', 'billing', 2, 1, 3),
            (1764507300000, 'clerk', 'audit', 1, 0, 0),
            (1764507900000, 'stripe', 'billing', 0, 2, 1)
        `;
        const tablesBefore = yield* sql<{ name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'usage_%'
        `;

        yield* migrate(db, { migrationsFolder });
        const hours = yield* sql`
          SELECT hour, requests, request_bytes AS requestBytes, attempts,
                 relay_attempts AS relayAttempts, delivered, failed, version,
                 sent_version AS sentVersion, settled_version AS settledVersion
          FROM usage_hours ORDER BY hour
        `;
        const flush = yield* sql`SELECT * FROM usage_flush`;

        expect(tablesBefore).toEqual([]);
        expect(hours).toEqual([
          {
            hour: 1764504000000,
            requests: 6,
            requestBytes: 0,
            attempts: 7,
            relayAttempts: 0,
            delivered: 3,
            failed: 1,
            version: 1,
            sentVersion: 0,
            settledVersion: 0,
          },
          {
            hour: 1764507600000,
            requests: 4,
            requestBytes: 0,
            attempts: 3,
            relayAttempts: 0,
            delivered: 0,
            failed: 2,
            version: 1,
            sentVersion: 0,
            settledVersion: 0,
          },
        ]);
        // Nothing reported yet: every hour is waiting to be.
        expect(flush).toEqual([]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "an hour sent before each hour kept its own time takes the last report's",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeSentAt });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO usage_hours (hour, requests, version, sent_version, settled_version) VALUES
            (3600000, 1, 2, 2, 1),
            (7200000, 1, 1, 0, 0)
        `;
        yield* sql`
          INSERT INTO usage_flush (id, last_sent_at, unconfirmed_sends) VALUES (1, 5000000, 1)
        `;

        yield* migrate(db, { migrationsFolder });
        const hours = yield* sql`
          SELECT hour, sent_at AS sentAt FROM usage_hours ORDER BY hour
        `;

        // The sent one is waiting for the ledger from the last report;
        // the other was never sent.
        expect(hours).toEqual([
          { hour: 3600000, sentAt: 5000000 },
          { hour: 7200000, sentAt: null },
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "reporting reads only the index of hours not yet settled, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // A year of hours, all settled but the last three, each sent at
        // the start of its hour; the very last counted since it was sent.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8760)
          INSERT INTO usage_hours (hour, requests, version, sent_version, settled_version, sent_at)
          SELECT i * 3600000, 1, 2,
                 CASE WHEN i = 8760 THEN 1 ELSE 2 END,
                 CASE WHEN i > 8757 THEN 1 ELSE 2 END,
                 i * 3600000
          FROM n
        `;

        const unsettled = MeterRepositorySqlite.unsettledQuery(db, {
          limit: 168,
          after: undefined,
        });
        const unsettledAfter = MeterRepositorySqlite.unsettledQuery(db, {
          limit: 168,
          after: DateTime.makeUnsafe(8758 * 3600000),
        });
        const unsent = MeterRepositorySqlite.unsentQuery(db, 168);
        // At a cutoff of 8758's start, 8758 is due again and 8759 is not.
        const due = MeterRepositorySqlite.dueQuery(db, {
          limit: 168,
          sentNoLaterThan: DateTime.makeUnsafe(8758 * 3600000),
        });
        const oldestWaiting = MeterRepositorySqlite.oldestWaitingQuery;
        const plans = {
          unsettled: yield* planOf(db, unsettled.getSQL()),
          unsettledAfter: yield* planOf(db, unsettledAfter.getSQL()),
          unsent: yield* planOf(db, unsent.getSQL()),
          due: yield* planOf(db, due.getSQL()),
          oldestWaiting: yield* planOf(db, oldestWaiting),
        };

        expect(plans.unsettled).toContain(
          "SCAN usage_hours USING INDEX usage_hours_unsettled",
        );
        expect(plans.unsettledAfter).toContain(
          "SEARCH usage_hours USING INDEX usage_hours_unsettled (hour>?)",
        );
        expect(plans.unsent).toContain(
          "SCAN usage_hours USING INDEX usage_hours_unsettled",
        );
        expect(plans.due).toContain(
          "SCAN usage_hours USING INDEX usage_hours_unsettled",
        );
        expect(plans.oldestWaiting).toContain(
          "SCAN usage_hours USING INDEX usage_hours_unsettled",
        );
        for (const plan of Object.values(plans)) {
          expect(plan.join("\n")).not.toMatch(/SCAN usage_hours$/m);
        }
        expect((yield* unsettled).map((row) => row.hour / 3600000)).toEqual([
          8758, 8759, 8760,
        ]);
        expect(
          (yield* unsettledAfter).map((row) => row.hour / 3600000),
        ).toEqual([8759, 8760]);
        expect((yield* unsent).map((row) => row.hour / 3600000)).toEqual([
          8760,
        ]);
        expect((yield* due).map((row) => row.hour / 3600000)).toEqual([
          8758, 8760,
        ]);
        expect(yield* db.all(oldestWaiting)).toEqual([
          { sentAt: 8758 * 3600000 },
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a name's secrets, and its newest version, are read by the table's key, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 300 names of each kind, three versions each, the oldest ended.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1800)
          INSERT INTO secrets
            (kind, name, version, ciphertext, nonce, key_version, last_four,
             set_at, set_by, accepted_until)
          SELECT CASE WHEN i % 2 = 0 THEN 'source' ELSE 'destination' END,
                 printf('name%03d', (i - 1) / 6), ((i - 1) / 2) % 3 + 1,
                 x'00', x'00', 1, 'abcd', i, 'test',
                 CASE ((i - 1) / 2) % 3 WHEN 2 THEN NULL WHEN 1 THEN 5000 ELSE 10 END
          FROM n
        `;

        const read = SecretRepositorySqlite.readQuery(
          db,
          "source",
          "name007",
          DateTime.makeUnsafe(1000),
        );
        const latest = SecretRepositorySqlite.latestQuery(
          db,
          "source",
          "name007",
        );
        const readPlan = (yield* planOf(db, read.getSQL())).join("\n");
        const latestPlan = (yield* planOf(db, latest.getSQL())).join("\n");
        const found = yield* read;

        for (const plan of [readPlan, latestPlan]) {
          expect(plan).toMatch(
            /SEARCH secrets USING (COVERING )?INDEX sqlite_autoindex_secrets_1 \(kind=\? AND name=\?\)/,
          );
          expect(plan).not.toMatch(/SCAN secrets/);
        }
        // The current one and the previous one not yet ended, newest first.
        expect(found.map((row) => [row.version, row.acceptedUntil])).toEqual([
          [3, null],
          [2, 5000],
        ]);
        expect(yield* latest).toEqual([{ latest: 3 }]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a request stored before verdicts has none, and is no test event",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeVerification });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, content_type, body_size, delivery_count, body)
          VALUES
            ('req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             1764158400000, 'POST', '/stripe', '', 'stripe', '{}', NULL, 2, 0,
             x'7b7d')
        `;

        yield* migrate(db, { migrationsFolder });
        const read = yield* Effect.gen(function* () {
          const repository = yield* RequestRepository;
          return {
            found: yield* repository.findById(
              RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TA"),
            ),
            none: yield* repository.list({
              limit: 10,
              before: undefined,
              notBefore: undefined,
              source: undefined,
              deliveries: undefined,
              verification: "none",
            }),
          };
        }).pipe(
          Effect.provide(
            RequestRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        const request = Option.getOrThrow(read.found);
        expect(request.verification).toBeNull();
        expect(request.test).toBe(false);
        expect(request.held).toBe(false);
        expect(read.none.map((summary) => summary.id)).toEqual([request.id]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a request stored before event types were read has none, and gives no column a value it cannot",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder: beforeEventType });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, content_type, body_size, delivery_count, body)
          VALUES
            ('req_01JDK3V8Q2Z5X7W9B4N6M0R1TA', 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             1764158400000, 'POST', '/stripe', '', 'stripe', '{}',
             'application/json', 22, 0,
             CAST('{"type":"invoice.paid"}' AS BLOB))
        `;

        yield* migrate(db, { migrationsFolder });
        const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TA");
        const read = yield* Effect.gen(function* () {
          const repository = yield* RequestRepository;
          return {
            found: yield* repository.findById(id),
            fields: yield* repository.fields([id], ["type"]),
          };
        }).pipe(
          Effect.provide(
            RequestRepositorySqlite.layer.pipe(
              Layer.provide(Layer.succeed(Database, db)),
            ),
          ),
        );

        // Not read again: a request never changes.
        expect(Option.getOrThrow(read.found).eventType).toBeNull();
        // Its body is still read for a column.
        expect(read.fields.get(id)).toEqual({ type: '"invoice.paid"' });
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a page's columns are read by primary key, the identifiers bound as one value",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/stripe', '', 'stripe',
                 '{}', 0, 1, CAST(printf('{"n":%d}', i) AS BLOB)
          FROM n
        `;

        const ids = Array.from(
          { length: 100 },
          (_, i) => `req_${String(1000 + i).padStart(5, "0")}` as RequestId,
        );
        const query = RequestRepositorySqlite.fieldsQuery(ids, [
          "n",
          "a.b",
          "c[0]",
        ]);
        const plan = (yield* planOf(db, query)).join("\n");
        const found = yield* db.all<{ id: string; f0: string }>(query);

        expect(plan).toMatch(/SEARCH requests USING (INDEX|PRIMARY KEY)/);
        expect(plan).not.toMatch(/SCAN requests$/m);
        expect(found).toHaveLength(100);
        expect(found.find((row) => row.id === "req_01042")?.f0).toBe("1042");
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a search reads its candidates in order off an index, and searches them by primary key",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/stripe', '', 'stripe',
                 '{"x-n":"1"}', 8, i % 2, CAST(printf('{"n":%d}', i) AS BLOB)
          FROM n
        `;

        // A chunk of the search's candidates is the list's own statement,
        // newest first, with every filter it may have.
        const chunk = (query: Partial<RequestRepositorySqlite.ListQuery>) =>
          RequestRepositorySqlite.listQuery(db, {
            limit: SearchQuery.chunkRows,
            before: "req_01900" as RequestId,
            notBefore: undefined,
            source: undefined,
            deliveries: undefined,
            verification: undefined,
            ...query,
          }).getSQL();
        const plans = [
          (yield* planOf(db, chunk({}))).join("\n"),
          (yield* planOf(db, chunk({ source: "stripe" }))).join("\n"),
          (yield* planOf(db, chunk({ deliveries: "none" }))).join("\n"),
          (yield* planOf(db, chunk({ verification: "failed" }))).join("\n"),
          (yield* planOf(db, chunk({ deliveries: "failed" }))).join("\n"),
        ];
        const ids = Array.from(
          { length: SearchQuery.chunkRows },
          (_, i) => `req_${String(1000 + i).padStart(5, "0")}` as RequestId,
        );
        const terms = SearchQuery.SearchTerms.make([
          { _tag: "Field", path: "n", value: "1042" },
          { _tag: "Text", text: "1042" },
          { _tag: "Header", name: "x-n", value: "1" },
        ]);
        const matching = RequestRepositorySqlite.matchingQuery(ids, terms);
        const plan = (yield* planOf(db, matching)).join("\n");
        const found = yield* db.all<{ id: string }>(matching);

        for (const each of plans) {
          expect(each).not.toContain("USE TEMP B-TREE FOR ORDER BY");
          expect(each).not.toMatch(/SCAN requests$/m);
        }
        expect(plan).toMatch(/SEARCH requests USING (INDEX|PRIMARY KEY)/);
        expect(plan).not.toMatch(/SCAN requests$/m);
        expect(found).toEqual([{ id: "req_01042" }]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the failed requests are read off their own index, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 2000 requests, one in fifty failed, a third of them unchecked.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body, verification,
             verification_mode, verification_reason, verification_detail)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/stripe', '', 'stripe',
                 '{}', 0, 1, x'',
                 CASE WHEN i % 3 = 0 THEN NULL WHEN i % 50 = 1 THEN 'failed' ELSE 'verified' END,
                 CASE WHEN i % 3 = 0 THEN NULL ELSE 'enforce' END,
                 CASE WHEN i % 3 <> 0 AND i % 50 = 1 THEN 'NoMatch' ELSE NULL END,
                 CASE WHEN i % 3 = 0 THEN NULL ELSE '{"scheme":"stripe","check":{}}' END
          FROM n
        `;

        const query = {
          limit: 10,
          before: undefined,
          notBefore: undefined,
          source: undefined,
          deliveries: undefined,
          verification: "failed",
        } as const;
        const plan = (yield* planOf(
          db,
          RequestRepositorySqlite.listQuery(db, query).getSQL(),
        )).join("\n");
        const sourced = (yield* planOf(
          db,
          RequestRepositorySqlite.listQuery(db, {
            ...query,
            source: "stripe",
          }).getSQL(),
        )).join("\n");
        const found = yield* RequestRepositorySqlite.listQuery(db, query);

        expect(plan).toContain("requests_failed_verification");
        expect(plan).not.toMatch(/SCAN requests$/m);
        expect(sourced).not.toMatch(/SCAN requests$/m);
        expect(found.every((row) => row.verification === "failed")).toBe(true);
        expect(found).toHaveLength(10);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "a source's last failure is one seek on its own index, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 2000 requests from two sources, one in fifty failed.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body, verification,
             verification_mode, verification_reason, verification_detail)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/x', '',
                 CASE WHEN i % 2 = 0 THEN 'stripe' ELSE 'github' END,
                 '{}', 0, 1, x'',
                 CASE WHEN i % 50 < 2 THEN 'failed' ELSE 'verified' END,
                 'enforce',
                 CASE WHEN i % 50 < 2 THEN 'NoMatch' ELSE NULL END,
                 '{"scheme":"stripe","check":{}}'
          FROM n
        `;

        const query = RequestRepositorySqlite.lastFailureQuery(db, "stripe");
        const plan = (yield* planOf(db, query.getSQL())).join("\n");
        const found = yield* query;

        expect(plan).toContain("requests_failed_verification_source");
        expect(plan).not.toMatch(/SCAN requests/);
        // The newest failed from stripe: i = 2000, even and i % 50 < 2.
        expect(found.map((row) => row.id)).toEqual(["req_02000"]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "the held requests are read and counted off their own indexes, with no statistics gathered",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 2000 requests from two sources, one in fifty failed, half of
        // those under report.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body, verification,
             verification_mode, verification_reason, verification_detail)
          SELECT printf('req_%05d', i), 'env', i, 'POST', '/x', '',
                 CASE WHEN i % 2 = 0 THEN 'stripe' ELSE 'github' END,
                 '{}', 0, 0, x'',
                 CASE WHEN i % 50 < 4 THEN 'failed' ELSE 'verified' END,
                 CASE WHEN i % 50 < 2 THEN 'report' ELSE 'enforce' END,
                 CASE WHEN i % 50 < 4 THEN 'NoMatch' ELSE NULL END,
                 '{"scheme":"stripe","check":{}}'
          FROM n
        `;

        const all = RequestRepositorySqlite.heldQuery({
          limit: 10,
          before: undefined,
          source: undefined,
        });
        const bySource = RequestRepositorySqlite.heldQuery({
          limit: 10,
          before: "req_01000" as RequestId,
          source: "stripe",
        });
        const counted = RequestRepositorySqlite.heldCountQuery({
          source: "stripe",
          limit: 101,
        });
        const allPlan = (yield* planOf(db, all)).join("\n");
        const sourcePlan = (yield* planOf(db, bySource)).join("\n");
        const countPlan = (yield* planOf(db, counted)).join("\n");

        expect(allPlan).toContain("requests_held");
        expect(sourcePlan).toContain("requests_held_source");
        expect(countPlan).toContain("requests_held_source");
        for (const plan of [allPlan, sourcePlan, countPlan]) {
          expect(plan).not.toMatch(/SCAN requests$/m);
        }
        // Held: failed under enforce, i % 50 of 2 or 3.
        const found = yield* db.all<{ id: string }>(all);
        expect(found.map((row) => row.id)).toEqual([
          "req_01953",
          "req_01952",
          "req_01903",
          "req_01902",
          "req_01853",
          "req_01852",
          "req_01803",
          "req_01802",
          "req_01753",
          "req_01752",
        ]);
        const fromStripe = yield* db.all<{ id: string }>(bySource);
        expect(fromStripe[0]?.id).toBe("req_00952");
        expect(
          fromStripe.every((row) => Number(row.id.slice(4)) % 2 === 0),
        ).toBe(true);
        const [count] = yield* db.all<{ count: number }>(counted);
        // Of stripe's (even i), those with i % 50 = 2: 40 of them.
        expect(count?.count).toBe(40);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("slots and hours counted before verdicts were have none", () =>
    Effect.gen(function* () {
      const db = yield* BunDrizzle.makeWithDefaults({ relations });
      yield* migrate(db, { migrationsFolder: beforeSourceVerdicts });
      const sql = yield* SqliteClient.SqliteClient;
      yield* sql`INSERT INTO request_stats (slot, source, received) VALUES (0, 'stripe', 3)`;
      yield* sql`INSERT INTO usage_hours (hour, requests, version) VALUES (0, 3, 3)`;

      yield* migrate(db, { migrationsFolder });
      const stats = yield* sql<{
        received: number;
        verified: number;
        failed: number;
        held: number;
      }>`SELECT received, verified, failed, held FROM request_stats`;
      const hours = yield* sql<{
        requests: number;
        requests_rejected: number;
      }>`SELECT requests, requests_rejected FROM usage_hours`;

      expect(stats).toEqual([{ received: 3, verified: 0, failed: 0, held: 0 }]);
      expect(hours).toEqual([{ requests: 3, requests_rejected: 0 }]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect(
    "a destination's live issues, the lists of issues and their count are read off their indexes",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 3000 issues, all but one in a hundred resolved, over 30
        // destinations, and 2000 deliveries counted in them.
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
          INSERT INTO issues
            (id, environment_id, destination, kind, state, first_seen_at,
             last_seen_at, attempts_failed, deliveries_affected, last)
          SELECT printf('iss_%05d', i), 'env', printf('app%d', i % 30), '503',
                 CASE WHEN i % 100 = 0 THEN 'open'
                      WHEN i % 100 = 50 THEN 'acknowledged'
                      ELSE 'resolved' END,
                 i, i, 1, 1, '{}'
          FROM n
        `;
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO issue_deliveries (issue_id, delivery_id)
          SELECT printf('iss_%05d', i), printf('dlv_%05d', i) FROM n
        `;

        const live = IssueRows.liveOfStatement("app10", deliveryId);
        const lists = [
          IssueRepositorySqlite.listQuery({
            limit: 51,
            before: undefined,
            state: undefined,
          }),
          IssueRepositorySqlite.listQuery({
            limit: 51,
            before: undefined,
            state: "live",
          }),
          IssueRepositorySqlite.listQuery({
            limit: 51,
            before: "iss_02000" as never,
            state: "open",
          }),
          IssueRepositorySqlite.listQuery({
            limit: 51,
            before: undefined,
            state: "resolved",
          }),
        ];
        const counted = IssueRepositorySqlite.liveCountStatement(101);

        const livePlan = (yield* planOf(db, live)).join("\n");
        expect(livePlan).toMatch(
          /SEARCH issues USING INDEX issues_live_destination \(destination=\?\)/,
        );
        expect(livePlan).toMatch(/SEARCH issue_deliveries USING/);
        expect(livePlan).not.toMatch(/SCAN/);
        for (const query of lists) {
          const plan = (yield* planOf(db, query)).join("\n");
          expect(plan).not.toMatch(/USE TEMP B-TREE/);
          expect(plan).not.toMatch(/SCAN issues$/m);
        }
        const countPlan = (yield* planOf(db, counted)).join("\n");
        expect(countPlan).toMatch(/issues_live_id/);

        // And they read what they say.
        const found = yield* db.all<{ id: string; state: string }>(lists[1]!);
        expect(found).toHaveLength(51);
        expect(found[0]?.id).toBe("iss_03000");
        expect(found.every((row) => row.state !== "resolved")).toBe(true);
        const [count] = yield* db.all<{ count: number }>(counted);
        expect(count?.count).toBe(60);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "retention reads what aged out from the oldest, by primary key and the held index, never every request",
    () =>
      Effect.gen(function* () {
        const db = yield* BunDrizzle.makeWithDefaults({ relations });
        yield* migrate(db, { migrationsFolder });
        const sql = yield* SqliteClient.SqliteClient;
        // 2000 requests, a second apart from 1 January 2026, their
        // identifiers made the moment each was received; one in fifty
        // held; a delivery each for the rest, one in ten still pending.
        const from = Date.UTC(2026, 0, 1);
        yield* sql`
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
          INSERT INTO requests
            (id, environment_id, received_at, method, path, query, source,
             headers, body_size, delivery_count, body, verification,
             verification_mode)
          SELECT 'r' || i, 'env', ${from} + i * 1000, 'POST', '/stripe', '',
                 'stripe', '{}', 0, CASE WHEN i % 50 = 0 THEN 0 ELSE 1 END,
                 CAST('{}' AS BLOB),
                 CASE WHEN i % 50 = 0 THEN 'failed' ELSE NULL END,
                 CASE WHEN i % 50 = 0 THEN 'enforce' ELSE NULL END
          FROM n
        `;
        const ids = (yield* sql<{ id: string; receivedAt: number }>`
          SELECT id, received_at AS receivedAt FROM requests
        `).map((row) => ({
          old: row.id,
          made: RequestIds.floor(DateTime.makeUnsafe(row.receivedAt)),
        }));
        for (const { old, made } of ids) {
          const id = made.slice(0, -6) + old.slice(1).padStart(6, "0");
          yield* sql`UPDATE requests SET id = ${id} WHERE id = ${old}`;
        }
        yield* sql`
          INSERT INTO deliveries
            (id, environment_id, request_id, destination, url, status, created_at, due_at)
          SELECT 'dlv' || id, 'env', id, 'app', 'http://x',
                 CASE WHEN rowid % 10 = 0 THEN 'pending' ELSE 'delivered' END,
                 received_at,
                 CASE WHEN rowid % 10 = 0 THEN received_at ELSE NULL END
          FROM requests WHERE delivery_count = 1
        `;

        const at = (seconds: number) =>
          DateTime.makeUnsafe(from + seconds * 1000);
        const cutoffs = { all: at(1000), held: at(1500) };
        const plans = {
          aged: yield* planOf(
            db,
            RequestRepositorySqlite.agedQuery(cutoffs, 100),
          ),
          agedHeld: yield* planOf(
            db,
            RequestRepositorySqlite.agedHeldQuery(cutoffs, 100),
          ),
          waiting: yield* planOf(
            db,
            RequestRepositorySqlite.waitingQuery(cutoffs.all),
          ),
          oldest: yield* planOf(
            db,
            RequestRepositorySqlite.oldestFromQuery(cutoffs.all),
          ),
          oldestHeld: yield* planOf(
            db,
            RequestRepositorySqlite.oldestHeldFromQuery(cutoffs.held),
          ),
        };
        const aged = yield* db.all<{ id: string }>(
          RequestRepositorySqlite.agedQuery(cutoffs, 2000),
        );
        const agedHeld = yield* db.all<{ id: string }>(
          RequestRepositorySqlite.agedHeldQuery(cutoffs, 2000),
        );
        const [oldest] = yield* db.all<{ receivedAt: number }>(
          RequestRepositorySqlite.oldestFromQuery(cutoffs.all),
        );

        expect(plans.aged.join("\n")).toMatch(
          /SEARCH requests USING (INTEGER )?PRIMARY KEY \(rowid<\?\)|SEARCH requests USING INDEX sqlite_autoindex_requests_1 \(id<\?\)/,
        );
        expect(plans.aged.join("\n")).toContain("deliveries_request_id");
        expect(plans.agedHeld.join("\n")).toContain("requests_held (id<?)");
        expect(plans.waiting.join("\n")).toContain("deliveries_pending_due_at");
        expect(plans.oldest.join("\n")).toMatch(/\(id>\?\)/);
        expect(plans.oldestHeld.join("\n")).toContain("requests_held (id>?)");
        for (const plan of Object.values(plans)) {
          expect(plan.join("\n")).not.toMatch(/SCAN requests$/m);
          expect(plan.join("\n")).not.toContain("USE TEMP B-TREE");
        }
        // Received by the 1000th second, less the 80 of them with a
        // delivery pending (every tenth, but the held, which have none).
        expect(aged).toHaveLength(1000 - 80);
        // Held, and received after the 1000th and by the 1500th: one in
        // fifty of those. The twenty before are the general query's.
        expect(agedHeld).toHaveLength(10);
        expect(oldest?.receivedAt).toBe(from + 1001 * 1000);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
