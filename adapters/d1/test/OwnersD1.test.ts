/**
 * `Owners` on the directory: each environment's workspace, from the
 * control database's `environments`, in statements that bind no more
 * values than D1 allows however many environments a batch names; and,
 * with sign-in off, nobody, without a statement at all.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Owners } from "@durablehooks/usage/application/Owners";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { sql } from "drizzle-orm";
import { EffectLogger } from "drizzle-orm/effect-core";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { Effect, Layer, Ref } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as OwnersD1 from "../src/OwnersD1.ts";
import { relations } from "../src/schema.ts";
import { maxBoundParameters, StatementLog } from "./usageSupport.ts";

const migrationsFolder = new URL("../migrations", import.meta.url).pathname;

/**
 * A fresh control database that refuses a statement binding more values
 * than D1 does, and keeps the most any statement bound.
 */
const TestDatabase = Layer.effect(
  ControlDatabase,
  Effect.gen(function* () {
    const log = yield* StatementLog;
    const limit = Layer.succeed(EffectLogger, {
      logQuery: (query, params) =>
        Effect.gen(function* () {
          yield* Ref.update(log.statements, (n) => n + 1);
          yield* Ref.update(log.mostBound, (n) => Math.max(n, params.length));
          if (params.length > maxBoundParameters) {
            return yield* Effect.die(
              new Error(
                `too many SQL variables (${params.length}): ${query.slice(0, 120)}`,
              ),
            );
          }
        }),
    });
    const db = yield* BunDrizzle.make({ relations }).pipe(
      Effect.provide(limit),
      Effect.provide(BunDrizzle.DefaultServices),
    );
    yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
    return db;
  }),
).pipe(
  Layer.provideMerge(StatementLog.layer),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" })),
);

const environment = (n: number) =>
  EnvironmentId.make(`env_01JDK3V8Q2Z5X7W9B4N6M${String(n).padStart(5, "0")}`);

/** Puts an environment in the directory, in a workspace. */
const inDirectory = (id: EnvironmentId, workspaceId: string) =>
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    yield* db.run(
      sql`INSERT INTO environments (id, workspace_id, slug, name, created_at) VALUES (${id}, ${workspaceId}, ${id.slice(-12).toLowerCase()}, 'production', 0)`,
    );
  }).pipe(Effect.orDie);

const ownersOf = (ids: ReadonlyArray<EnvironmentId>) =>
  Effect.gen(function* () {
    return yield* (yield* Owners).of(ids);
  });

const withDirectory = <A, E>(
  effect: Effect.Effect<A, E, Owners | ControlDatabase | StatementLog>,
) =>
  effect.pipe(
    Effect.provide(
      OwnersD1.layerFor(true).pipe(Layer.provideMerge(TestDatabase)),
    ),
  );

describe("OwnersD1", () => {
  it.effect(
    "answers each environment's workspace, and leaves out those the directory has no row for",
    () =>
      withDirectory(
        Effect.gen(function* () {
          yield* inDirectory(environment(1), "org_acme");
          yield* inDirectory(environment(2), "org_globex");

          const found = yield* ownersOf([
            environment(1),
            environment(2),
            environment(3),
            environment(1),
          ]);

          expect(new Map(found)).toEqual(
            new Map([
              [environment(1), "org_acme"],
              [environment(2), "org_globex"],
            ]),
          );
          expect(yield* ownersOf([])).toEqual(new Map());
        }),
      ),
  );

  it.effect(
    "asks about any number of environments within D1's bound parameters",
    () =>
      withDirectory(
        Effect.gen(function* () {
          const many = Array.from({ length: 1_234 }, (_, n) => environment(n));
          for (const id of many.filter((_, n) => n % 3 === 0)) {
            yield* inDirectory(id, `org_${id.slice(-3)}`);
          }
          const log = yield* StatementLog;
          yield* Ref.set(log.mostBound, 0);
          yield* Ref.set(log.statements, 0);

          const found = yield* ownersOf(many);

          expect(found.size).toBe(Math.ceil(many.length / 3));
          expect(found.get(environment(3))).toBe(
            `org_${environment(3).slice(-3)}`,
          );
          expect(yield* Ref.get(log.mostBound)).toBeLessThanOrEqual(1);
          expect(yield* Ref.get(log.statements)).toBe(
            Math.ceil(many.length / OwnersD1.idsPerStatement),
          );
        }),
      ),
  );

  it.effect("with sign-in off, answers nobody without asking", () =>
    Effect.gen(function* () {
      yield* inDirectory(environment(1), "org_acme");
      const log = yield* StatementLog;
      const before = yield* Ref.get(log.statements);

      const found = yield* ownersOf([environment(1)]).pipe(
        Effect.provide(OwnersD1.layerFor(false)),
      );

      expect(found.size).toBe(0);
      expect(yield* Ref.get(log.statements)).toBe(before);
    }).pipe(Effect.provide(TestDatabase)),
  );
});
