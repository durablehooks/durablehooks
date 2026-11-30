/**
 * The usage context's `Owners` port on the control database's directory:
 * which workspace each of some environments belongs to, for the ledger to
 * attribute their usage.
 *
 * A batch of reports names up to a hundred environments, and D1 binds at
 * most 100 values to a statement. So the list goes as one JSON text value,
 * read with `json_each`, as the ledger's repository sends its lists, and a
 * list longer than `idsPerStatement` is asked in several statements. An
 * environment the directory has no row for (deleted, or never there) is
 * left out of the answer, which the port reads as no workspace.
 *
 * With sign-in off there are no workspaces, and the directory holds
 * nothing worth asking: `layerFor(false)` answers nobody without a query,
 * as ingest decides the same thing from the same switch.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { Owners } from "@durablehooks/usage/application/Owners";
import { WorkspaceRef } from "@durablehooks/usage/domain/UsageScope";
import { sql } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";

/**
 * The most identifiers one statement's JSON list holds: a few kilobytes,
 * well inside what D1 takes as one value.
 */
export const idsPerStatement = 500;

const Rows = Schema.Array(
  Schema.Struct({ environmentId: EnvironmentId, workspaceId: WorkspaceRef }),
);
const decodeRows = Schema.decodeUnknownEffect(Rows);

/** The question for one run of identifiers. */
export const ownersQuery = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  sql`SELECT e.id AS "environmentId", e.workspace_id AS "workspaceId" FROM environments AS e WHERE e.id IN (SELECT value FROM json_each(${JSON.stringify(environmentIds)}))`;

/** `Owners` on the directory: one statement per `idsPerStatement`. */
export const layer = Layer.effect(
  Owners,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const of = Effect.fn("Owners.of")(function* (
      environmentIds: ReadonlyArray<EnvironmentId>,
    ) {
      yield* Effect.annotateCurrentSpan(
        "durablehooks.usage.environments",
        environmentIds.length,
      );
      const found = new Map<EnvironmentId, WorkspaceRef | null>();
      const unique = [...new Set(environmentIds)];
      for (let start = 0; start < unique.length; start += idsPerStatement) {
        const rows = yield* decodeRows(
          yield* db.all(
            ownersQuery(unique.slice(start, start + idsPerStatement)),
          ),
        );
        for (const row of rows) {
          found.set(row.environmentId, row.workspaceId);
        }
      }
      return found;
    }, failAs("Owners.of"));

    return Owners.of({ of });
  }),
);

/** With sign-in off: nobody owns anything, and nothing is asked. */
export const unowned = Layer.succeed(
  Owners,
  Owners.of({
    of: () => Effect.succeed(new Map<EnvironmentId, WorkspaceRef | null>()),
  }),
);

/**
 * The directory with sign-in on, nobody with it off: what a Worker that
 * reads `DURABLEHOOKS_AUTH` provides.
 */
export const layerFor = (signIn: boolean) => (signIn ? layer : unowned);
