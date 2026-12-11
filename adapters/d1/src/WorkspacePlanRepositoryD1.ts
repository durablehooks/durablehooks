/**
 * The billing context's `WorkspacePlanRepository` on the control
 * database's `workspace_plans`: one workspace's row, or the rows of many.
 *
 * Every method is one statement, as D1 needs. Many workspaces go as one
 * JSON text value read with `json_each`, as every read of the control
 * database by a list does, so a batch of a hundred environments' workspaces
 * binds one value, not a hundred. A workspace with no row is left out of
 * the answer, which `Plans` reads as Free.
 *
 * Subscriptions and operator grants write these rows. A plan's name that does not decode is then a broken
 * invariant, since only they write these rows, with names `Plan.ts` has.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { WorkspacePlanRepository } from "@durablehooks/billing/application/WorkspacePlanRepository";
import { PlanName } from "@durablehooks/billing/domain/Plan";
import { WorkspaceRef } from "@durablehooks/billing/domain/WorkspaceRef";
import { sql } from "drizzle-orm";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";

const Rows = Schema.Array(
  Schema.Struct({ workspaceId: WorkspaceRef, plan: PlanName }),
);
const decodeRows = (rows: ReadonlyArray<unknown>) =>
  Schema.decodeUnknownEffect(Rows)(rows).pipe(Effect.orDie);

/** The plans of some workspaces, every identifier at once. */
export const plansQuery = (workspaceIds: ReadonlyArray<string>, now: number) =>
  sql`SELECT p.workspace_id AS "workspaceId", CASE WHEN json_extract(p.details,'$.grant.until')<=${now} THEN 'free' ELSE p.plan END AS "plan" FROM workspace_plans AS p WHERE p.workspace_id IN (SELECT value FROM json_each(${JSON.stringify(workspaceIds)}))`;

export const layer = Layer.effect(
  WorkspacePlanRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const planOf = Effect.fn("WorkspacePlanRepository.planOf")(function* (
      workspaceId: WorkspaceRef,
    ) {
      const rows = yield* decodeRows(
        yield* db.all(
          plansQuery([workspaceId], yield* Clock.currentTimeMillis),
        ),
      );
      return Option.map(Option.fromUndefinedOr(rows[0]), (row) => row.plan);
    }, failAs("WorkspacePlanRepository.planOf"));

    const plansOf = Effect.fn("WorkspacePlanRepository.plansOf")(function* (
      workspaceIds: ReadonlyArray<WorkspaceRef>,
    ) {
      const found = new Map<WorkspaceRef, PlanName>();
      if (workspaceIds.length === 0) {
        return found;
      }
      const rows = yield* decodeRows(
        yield* db.all(
          plansQuery(
            [...new Set(workspaceIds)],
            yield* Clock.currentTimeMillis,
          ),
        ),
      );
      for (const row of rows) {
        found.set(row.workspaceId, row.plan);
      }
      return found;
    }, failAs("WorkspacePlanRepository.plansOf"));

    return WorkspacePlanRepository.of({ planOf, plansOf });
  }),
);
