/**
 * A workspace's plan: the one its row names, Free with no row, on the
 * deployment's catalog; many at once in one question, every one answered.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Option } from "effect";
import { Plans } from "../src/application/Plans.ts";
import { WorkspacePlanRepository } from "../src/application/WorkspacePlanRepository.ts";
import * as Plan from "../src/domain/Plan.ts";

const rows = new Map<string, Plan.PlanName>([
  ["org_pro", "pro"],
  ["org_scale", "scale"],
  ["org_free", "free"],
]);

const asked: Array<ReadonlyArray<string>> = [];

const repository = Layer.succeed(
  WorkspacePlanRepository,
  WorkspacePlanRepository.of({
    planOf: (workspaceId) =>
      Effect.succeed(Option.fromUndefinedOr(rows.get(workspaceId))),
    plansOf: (workspaceIds) =>
      Effect.sync(() => {
        asked.push(workspaceIds);
        return new Map(
          workspaceIds.flatMap((id) => {
            const name = rows.get(id);
            return name === undefined ? [] : [[id, name] as const];
          }),
        );
      }),
  }),
);

describe("Plans", () => {
  it.effect("a workspace's plan is its row's, and Free with none", () =>
    Effect.gen(function* () {
      const plans = yield* Plans;

      expect(yield* plans.of("org_pro")).toBe(Plan.pro);
      expect(yield* plans.of("org_free")).toBe(Plan.free);
      expect(yield* plans.of("org_new")).toBe(Plan.free);
    }).pipe(Effect.provide(Plans.layer().pipe(Layer.provide(repository)))),
  );

  it.effect("many at once, in one question, each answered once", () =>
    Effect.gen(function* () {
      asked.length = 0;
      const plans = yield* Plans;

      const found = yield* plans.ofMany(["org_scale", "org_new", "org_scale"]);

      expect([...found.entries()]).toEqual([
        ["org_scale", Plan.scale],
        ["org_new", Plan.free],
      ]);
      expect(asked).toEqual([["org_scale", "org_new"]]);
      expect((yield* plans.ofMany([])).size).toBe(0);
      expect(asked).toHaveLength(1);
    }).pipe(Effect.provide(Plans.layer().pipe(Layer.provide(repository)))),
  );

  it.effect("on a local stack's catalog, Free is its Free", () =>
    Effect.gen(function* () {
      const plans = yield* Plans;

      expect((yield* plans.of("org_new")).allowance).toBe(5);
      expect(yield* plans.of("org_pro")).toBe(Plan.pro);
    }).pipe(
      Effect.provide(
        Plans.layer(Plan.Catalog.make({ freeAllowance: 5 })).pipe(
          Layer.provide(repository),
        ),
      ),
    ),
  );
});
