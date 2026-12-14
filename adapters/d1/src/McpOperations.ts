/** A pending review becomes an audit record in the same statement that
 * claims it. An interrupted write stays uncertain and cannot be run twice. */
import { and, eq, exists, gt, isNotNull, lt, lte } from "drizzle-orm";
import { Clock, Effect } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { live } from "./McpGrants.ts";
import { member } from "./authTables.ts";
import {
  environments,
  mcpGrants as grants,
  mcpOperations as rows,
} from "./schema.ts";

interface Grant {
  readonly id: string;
  readonly userId: string;
  readonly environmentId: string;
  readonly clientName: string;
}

export const record = Effect.fn("McpOperations.record")(function* (
  grant: Grant,
  id: string,
  tool: string,
  sealed: string | null,
) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  // Expiration is enforced on access even when the stack is idle.
  yield* db.delete(rows).where(lt(rows.expiresAt, now - 30 * 86400000));
  if (sealed !== null) {
    yield* db
      .update(rows)
      .set({ sealed: null, state: "expired" })
      .where(and(eq(rows.state, "pending"), lte(rows.expiresAt, now)));
  }
  yield* db.insert(rows).values({
    id,
    grantId: grant.id,
    userId: grant.userId,
    environmentId: grant.environmentId,
    clientName: grant.clientName,
    tool,
    createdAt: now,
    expiresAt: now + 600000,
    state: sealed === null ? "read" : "pending",
    sealed,
  });
});

export const find = Effect.fn("McpOperations.find")(function* (id: string) {
  const db = yield* ControlDatabase;
  const [row] = yield* db.select().from(rows).where(eq(rows.id, id));
  return row;
});

export const claim = Effect.fn("McpOperations.claim")(function* (
  id: string,
  grantId: string,
  approve: boolean,
) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  const changed = yield* db
    .update(rows)
    .set({ state: approve ? "executing" : "declined", sealed: null })
    .where(
      and(
        eq(rows.id, id),
        eq(rows.grantId, grantId),
        eq(rows.state, "pending"),
        gt(rows.expiresAt, now),
        // Claim is the point of authorization. Recheck revocation, membership
        // and the signing session in this same write, after all browser I/O.
        exists(
          db
            .select({ id: grants.id })
            .from(grants)
            .innerJoin(environments, eq(environments.id, grants.environmentId))
            .innerJoin(
              member,
              and(
                eq(member.organizationId, environments.workspaceId),
                eq(member.userId, grants.userId),
              ),
            )
            .where(
              and(
                eq(grants.id, grantId),
                isNotNull(grants.access),
                live(db, now),
              ),
            ),
        ),
      ),
    )
    .returning({ id: rows.id });
  return changed.length === 1;
});

export const finish = Effect.fn("McpOperations.finish")(function* (
  id: string,
  result: string | null,
) {
  const db = yield* ControlDatabase;
  yield* db
    .update(rows)
    .set({ state: result === null ? "unconfirmed" : "accepted", result })
    .where(and(eq(rows.id, id), eq(rows.state, "executing")));
});
