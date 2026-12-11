/**
 * A workspace's plan, read from the control database as the meter reads
 * it: its row's plan, Free with no row, many at once in one statement
 * whatever their number, and a row naming no plan refused as a defect;
 * and `Plans` on it, the billing context's use case, here rather than
 * beside the context so it runs on the real repository.
 */
import { describe, expect } from "bun:test";
import { Plans } from "@durablehooks/billing/application/Plans";
import { WorkspacePlanRepository } from "@durablehooks/billing/application/WorkspacePlanRepository";
import * as Plan from "@durablehooks/billing/domain/Plan";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Effect, Exit, Layer, Option } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as WorkspacePlanRepositoryD1 from "../src/WorkspacePlanRepositoryD1.ts";
import { TestDatabase } from "./support.ts";

/** A row, as billing will write one. */
const row = (workspaceId: string, plan: string) =>
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    yield* db.run(
      sql`INSERT INTO workspace_plans (workspace_id, plan, updated_at) VALUES (${workspaceId}, ${plan}, 0)`,
    );
  }).pipe(Effect.orDie);

/** A fresh database for each test, with the repository and `Plans` on it. */
const layer = Plans.layer().pipe(
  Layer.provideMerge(WorkspacePlanRepositoryD1.layer),
  Layer.provideMerge(TestDatabase),
);

describe("WorkspacePlanRepositoryD1", () => {
  it.effect("reads one workspace's row, and none for a workspace without", () =>
    Effect.gen(function* () {
      yield* row("org_pro", "pro");
      const repository = yield* WorkspacePlanRepository;

      expect(yield* repository.planOf("org_pro")).toEqual(Option.some("pro"));
      expect(yield* repository.planOf("org_new")).toEqual(Option.none());
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reads many workspaces' rows in one question", () =>
    Effect.gen(function* () {
      yield* row("org_pro", "pro");
      yield* row("org_scale", "scale");
      const repository = yield* WorkspacePlanRepository;

      const found = yield* repository.plansOf([
        "org_pro",
        "org_new",
        "org_scale",
        "org_pro",
      ]);

      expect(Object.fromEntries(found)).toEqual({
        org_pro: "pro",
        org_scale: "scale",
      });
      expect((yield* repository.plansOf([])).size).toBe(0);
      // A batch's worth and more binds one value, as D1 needs.
      const many = Array.from({ length: 250 }, (_, n) => `org_${n}`);
      expect((yield* repository.plansOf(["org_pro", ...many])).size).toBe(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("through Plans: the row's plan, and Free with none", () =>
    Effect.gen(function* () {
      yield* row("org_scale", "scale");
      const plans = yield* Plans;

      expect(yield* plans.of("org_scale")).toBe(Plan.scale);
      expect(yield* plans.of("org_new")).toBe(Plan.free);
      expect([
        ...(yield* plans.ofMany(["org_new", "org_scale"])).values(),
      ]).toEqual([Plan.free, Plan.scale]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "through Plans, many at once: each workspace answered once, in the order asked, and none for none",
    () =>
      Effect.gen(function* () {
        yield* row("org_scale", "scale");
        const plans = yield* Plans;

        const found = yield* plans.ofMany([
          "org_scale",
          "org_new",
          "org_scale",
        ]);

        expect([...found.entries()]).toEqual([
          ["org_scale", Plan.scale],
          ["org_new", Plan.free],
        ]);
        expect((yield* plans.ofMany([])).size).toBe(0);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("through Plans on a local stack's catalog, Free is its Free", () =>
    Effect.gen(function* () {
      yield* row("org_pro", "pro");
      yield* row("org_free", "free");
      const plans = yield* Plans;

      expect((yield* plans.of("org_new")).allowance).toBe(5);
      expect((yield* plans.of("org_free")).allowance).toBe(5);
      expect(yield* plans.of("org_pro")).toBe(Plan.pro);
    }).pipe(
      Effect.provide(
        Plans.layer(Plan.Catalog.make({ freeAllowance: 5 })).pipe(
          Layer.provideMerge(WorkspacePlanRepositoryD1.layer),
          Layer.provideMerge(TestDatabase),
        ),
      ),
    ),
  );

  it.effect("a row naming no plan is a defect, not an answer", () =>
    Effect.gen(function* () {
      yield* row("org_odd", "enterprise");
      const repository = yield* WorkspacePlanRepository;

      const exit = yield* Effect.exit(repository.plansOf(["org_odd"]));

      expect(Exit.isFailure(exit) && Exit.hasDies(exit)).toBe(true);
    }).pipe(Effect.provide(layer)),
  );
});
