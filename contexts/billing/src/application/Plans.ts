/**
 * Which plan a workspace is on, as the deployment's catalog has it
 * (`Plan.ts`): the plan its row names, or Free with no row. Every reader
 * of a workspace's plan asks here, so "no row is Free" is said once.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option } from "effect";
import { Catalog, type Plan } from "../domain/Plan.ts";
import type { WorkspaceRef } from "../domain/WorkspaceRef.ts";
import { WorkspacePlanRepository } from "./WorkspacePlanRepository.ts";

export class Plans extends Context.Service<
  Plans,
  {
    /** One workspace's plan. */
    readonly of: (
      workspaceId: WorkspaceRef,
    ) => Effect.Effect<Plan, PersistenceError>;

    /** The plan of each workspace given, every one of them answered. */
    readonly ofMany: (
      workspaceIds: ReadonlyArray<WorkspaceRef>,
    ) => Effect.Effect<ReadonlyMap<WorkspaceRef, Plan>, PersistenceError>;
  }
>()("@durablehooks/billing/application/Plans") {
  /** On a catalog: the plans as sold, or a local stack's. */
  static readonly layer = (catalog: Catalog = Catalog.standard) =>
    Layer.effect(
      Plans,
      Effect.gen(function* () {
        const repository = yield* WorkspacePlanRepository;

        const of = Effect.fn("Plans.of")(function* (workspaceId: WorkspaceRef) {
          return Option.match(yield* repository.planOf(workspaceId), {
            onNone: () => catalog.free,
            onSome: (name) => Catalog.plan(catalog, name),
          });
        });

        const ofMany = Effect.fn("Plans.ofMany")(function* (
          workspaceIds: ReadonlyArray<WorkspaceRef>,
        ) {
          yield* Effect.annotateCurrentSpan(
            "durablehooks.billing.workspaces",
            workspaceIds.length,
          );
          const unique = [...new Set(workspaceIds)];
          const rows =
            unique.length === 0
              ? new Map<WorkspaceRef, never>()
              : yield* repository.plansOf(unique);
          return new Map(
            unique.map((workspaceId): [WorkspaceRef, Plan] => {
              const name = rows.get(workspaceId);
              return [
                workspaceId,
                name === undefined ? catalog.free : Catalog.plan(catalog, name),
              ];
            }),
          );
        });

        return Plans.of({ of, ofMany });
      }),
    );
}
