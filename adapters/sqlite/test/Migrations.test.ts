/**
 * A database that was in use before a migration keeps working after it.
 * Each environment migrates itself when it is next opened, with whatever
 * rows it has, so a migration is tested against a row written before it.
 */
import { afterAll, describe, expect } from "bun:test";
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { it } from "@durablehooks/testing/it";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { sql as drizzleSql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option } from "effect";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/Database.ts";
import * as DeliveryRepositorySqlite from "../src/DeliveryRepositorySqlite.ts";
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

const before = migrationsBefore("_delivery_timeout");
const beforeVia = migrationsBefore("_delivery_via");
const beforeRetries = migrationsBefore("_retries");
afterAll(() => {
  rmSync(before, { recursive: true, force: true });
  rmSync(beforeVia, { recursive: true, force: true });
  rmSync(beforeRetries, { recursive: true, force: true });
});

const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

describe("Migrations", () => {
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
            (id, environment_id, request_id, destination, url, status, created_at, due_at, attempt_count)
          VALUES
            (${deliveryId}, 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', 'req_01JDK3V8Q2Z5X7W9B4N6M0R1TC',
             'app', 'http://localhost:3000/hooks', 'failed', 1764158400000, NULL, 1)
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
        // Without statistics SQLite cannot tell the partial index is the
        // smaller, and reads `deliveries_status_id` instead: what this shows
        // is that the condition, written out, lets it use the index at all.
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
        expect(details.join("\n")).not.toContain("deliveries_status_id");
        expect(details.join("\n")).not.toMatch(/SCAN deliveries$/m);
        // The oldest pending one for a machine.
        expect(found.map((row) => row.id)).toEqual(["dlv_00100"]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
