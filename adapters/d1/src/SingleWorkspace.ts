/** Preflight the single-workspace limit without returning tenant data. */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { Effect } from "effect";
import type { ControlDatabase } from "./ControlDatabase.ts";
import { organization } from "./authTables.ts";

export const occupied = Effect.fn("SingleWorkspace.occupied")(function* (
  db: ControlDatabase["Service"],
) {
  const rows = yield* db
    .select({ id: organization.id })
    .from(organization)
    .limit(1);
  return rows.length > 0;
}, failAs("SingleWorkspace.occupied"));
