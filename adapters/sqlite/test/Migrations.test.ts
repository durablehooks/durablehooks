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
import { Effect, Layer, Option } from "effect";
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
afterAll(() => rmSync(before, { recursive: true, force: true }));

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
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
