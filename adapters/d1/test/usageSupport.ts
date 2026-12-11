/**
 * What the ledger's tests run on: `Ledger` and `UsageReads` on the real
 * repository, on a fresh in-memory SQLite database with the committed
 * Usage migrations applied. The directory is a stand-in (`TestOwners`):
 * here it is a map the test fills, which can be made to fail, and which
 * records what it was asked.
 *
 * The database refuses a statement that binds more values than D1 allows,
 * as `adapters/sqlite`'s `BunDatabase` does for an object's: Bun's SQLite
 * allows thousands, so a statement that fails deployed would otherwise pass
 * every test here. It also keeps the most any statement bound, for a test
 * to read, and can run a write between two statements of a read
 * (`StatementLog.between`): D1 holds no transaction, so another Worker's
 * statements land between any two of ours.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Ledger } from "@durablehooks/usage/application/Ledger";
import { Owners } from "@durablehooks/usage/application/Owners";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import type { MeterTotals } from "@durablehooks/usage/domain/Meter";
import { type Grain, UsageRange } from "@durablehooks/usage/domain/UsageRange";
import {
  HourTotals,
  UsageReport,
} from "@durablehooks/usage/domain/UsageReport";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { EffectLogger } from "drizzle-orm/effect-core";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { Context, DateTime, Effect, Layer, Option, Ref } from "effect";
import * as LedgerRepositoryD1 from "../src/LedgerRepositoryD1.ts";
import { UsageDatabase } from "../src/UsageDatabase.ts";
import { relations } from "../src/usageSchema.ts";

const migrationsFolder = new URL("../usage-migrations", import.meta.url)
  .pathname;

/** The most values D1 binds to one statement. */
export const maxBoundParameters = 100;

/** A write to run once `after` more statements have run. */
interface Interjection {
  readonly after: number;
  readonly run: Effect.Effect<void>;
}

/** What the test database saw of the statements it ran. */
export class StatementLog extends Context.Service<
  StatementLog,
  {
    /** The most values any one statement bound. */
    readonly mostBound: Ref.Ref<number>;
    /** How many statements ran. */
    readonly statements: Ref.Ref<number>;
    /** What `between` will run, and how many statements it waits for. */
    readonly interjection: Ref.Ref<Option.Option<Interjection>>;
  }
>()("@durablehooks/d1/test/StatementLog") {
  static readonly layer = Layer.effect(
    StatementLog,
    Effect.all({
      mostBound: Ref.make(0),
      statements: Ref.make(0),
      interjection: Ref.make<Option.Option<Interjection>>(Option.none()),
    }),
  );

  /**
   * Runs `run` once `after` more statements have run and before the next,
   * as another Worker's write lands between two statements of ours.
   */
  static readonly between = (after: number, run: Effect.Effect<void>) =>
    Effect.gen(function* () {
      const log = yield* StatementLog;
      yield* Ref.set(log.interjection, Option.some({ after, run }));
    });
}

/** A fresh Usage database with its migrations applied, and nothing in it. */
export const UsageTestDatabase = Layer.effect(
  UsageDatabase,
  Effect.gen(function* () {
    const log = yield* StatementLog;
    // Drizzle shows its logger every statement, with its values, before it
    // runs it: the one place to refuse what D1 would. Refused as a defect,
    // as the logger may not fail, and as a mistake in a repository is one.
    const limit = Layer.succeed(EffectLogger, {
      logQuery: (query, params) =>
        Effect.gen(function* () {
          const interjection = yield* Ref.get(log.interjection);
          if (Option.isSome(interjection)) {
            const { after, run } = interjection.value;
            if (after > 0) {
              yield* Ref.set(
                log.interjection,
                Option.some({ after: after - 1, run }),
              );
            } else {
              yield* Ref.set(log.interjection, Option.none());
              yield* run;
            }
          }
          yield* Ref.update(log.statements, (n) => n + 1);
          yield* Ref.update(log.mostBound, (n) => Math.max(n, params.length));
          if (params.length > maxBoundParameters) {
            return yield* Effect.die(
              new Error(
                `too many SQL variables (${params.length} > ${maxBoundParameters}, D1's limit): ${query.slice(0, 120)}`,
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

/**
 * The directory of a test: each environment's workspace, every question
 * asked of it, and a switch to make it fail.
 */
export class TestOwners extends Context.Service<
  TestOwners,
  {
    readonly owners: Ref.Ref<ReadonlyMap<EnvironmentId, string>>;
    readonly asked: Ref.Ref<ReadonlyArray<ReadonlyArray<EnvironmentId>>>;
    readonly broken: Ref.Ref<boolean>;
  }
>()("@durablehooks/d1/test/TestOwners") {
  static readonly layer = Layer.effect(
    TestOwners,
    Effect.all({
      owners: Ref.make<ReadonlyMap<EnvironmentId, string>>(new Map()),
      asked: Ref.make<ReadonlyArray<ReadonlyArray<EnvironmentId>>>([]),
      broken: Ref.make(false),
    }),
  );
}

const OwnersTest = Layer.effect(
  Owners,
  Effect.gen(function* () {
    const test = yield* TestOwners;
    return Owners.of({
      of: (environmentIds) =>
        Effect.gen(function* () {
          yield* Ref.update(test.asked, (all) => [...all, environmentIds]);
          if (yield* Ref.get(test.broken)) {
            return yield* new PersistenceError({
              operation: "Owners.of",
              cause: "the directory is down",
            });
          }
          const owners = yield* Ref.get(test.owners);
          return new Map(
            environmentIds.map((id) => [id, owners.get(id) ?? null]),
          );
        }),
    });
  }),
);

/** The ledger and its reads, on one database, with a directory to fill. */
export const UsageTestLayer = Layer.mergeAll(
  Ledger.layer,
  UsageReads.layer,
).pipe(
  Layer.provide(OwnersTest),
  Layer.provideMerge(TestOwners.layer),
  Layer.provideMerge(LedgerRepositoryD1.layer),
  Layer.provideMerge(UsageTestDatabase),
);

/** A moment, from its ISO form. */
export const at = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

/** An environment of a test, told apart by its last digit. */
export const environment = (n: number): EnvironmentId =>
  EnvironmentId.make(`env_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`);

/**
 * A report from an environment: its hours as `[start, version, meters]`,
 * sent at the first hour's start unless told otherwise.
 */
export const report = (
  environmentId: EnvironmentId,
  hours: ReadonlyArray<readonly [string, number, MeterTotals]>,
  options: {
    readonly sentAt?: string;
    readonly storageBytes?: number | null;
    readonly final?: boolean;
  } = {},
): UsageReport =>
  new UsageReport({
    environmentId,
    sentAt: at(options.sentAt ?? hours[0]?.[0] ?? "2026-11-30T12:00:00Z"),
    hours: hours.map(
      ([hour, version, meters]) =>
        new HourTotals({ hour: at(hour), version, meters }),
    ),
    storageBytes: options.storageBytes ?? null,
    final: options.final ?? false,
  });

/** A range, from and until ISO moments, at a grain. */
export const range = (from: string, until: string, grain: Grain): UsageRange =>
  new UsageRange({ from: at(from), until: at(until), grain });
