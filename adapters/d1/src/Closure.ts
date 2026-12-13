/** Claim and revoke in one native D1 batch. The nonce gates every write, including
 * when the workspace disappeared or another member joined during a provider read. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy";
import { DateTime, Effect, Schema } from "effect";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { eq, sql } from "drizzle-orm";
import * as RetryingD1 from "./RetryingD1.ts";
import { Control } from "./ControlDatabaseResource.ts";
import type { ControlDatabase } from "./ControlDatabase.ts";
import { closureReadiness, pendingPurges } from "./schema.ts";

// Bump for any incompatible change to ingress, the directory, object or
// purge consumer. Old approvals cannot enable a new protocol.
const protocol = "closure-v1";
export const enabled = Effect.fn("Closure.enabled")(function* (
  db: ControlDatabase["Service"],
) {
  const rows = yield* db
    .select({ protocol: closureReadiness.protocol })
    .from(closureReadiness)
    .where(eq(closureReadiness.protocol, protocol))
    .limit(1);
  return rows.length === 1;
}, failAs("Closure.enabled"));

export const bind = Effect.gen(function* () {
  const binding = yield* Cloudflare.D1.QueryDatabase(Control);
  return Effect.fn("Closure.commit")(function* (
    workspace: string,
    user: string,
    account: boolean,
    revision: number,
  ) {
    const raw = yield* binding.raw.pipe(Effect.provide(RuntimeContext.phantom));
    const db = RetryingD1.wrap(raw);
    const now = DateTime.formatIso(yield* DateTime.now);
    const nonce = crypto.randomUUID();
    const guard =
      "EXISTS (SELECT 1 FROM closed_workspaces WHERE workspace_id=? AND request_id=?)";
    const gated = (statement: string, value: string) =>
      db.prepare(statement + " AND " + guard).bind(value, workspace, nonce);
    const envs = "(SELECT id FROM environments WHERE workspace_id=?)";
    const results = yield* Effect.tryPromise({
      try: () =>
        db.batch([
          db
            .prepare(
              `INSERT INTO closed_workspaces(workspace_id,request_id)
     SELECT o.id,? FROM organization o JOIN member m ON m.organizationId=o.id
     LEFT JOIN workspace_plans p ON p.workspace_id=o.id
     WHERE o.id=? AND m.userId=? AND m.role='owner'
     AND NOT EXISTS (SELECT 1 FROM member WHERE organizationId=o.id AND userId<>m.userId)
     AND NOT EXISTS (SELECT 1 FROM invitation WHERE organizationId=o.id AND status='pending' AND expiresAt>?)
     AND (?=0 OR NOT EXISTS (SELECT 1 FROM member WHERE userId=m.userId AND organizationId<>o.id))
     AND coalesce(p.revision,-1)=? AND coalesce(p.plan,'free')='free'
     AND EXISTS (SELECT 1 FROM closure_readiness WHERE protocol=?)
     ON CONFLICT DO NOTHING`,
            )
            .bind(
              nonce,
              workspace,
              user,
              now,
              Number(account),
              revision,
              protocol,
            ),
          gated(
            "INSERT INTO pending_purges SELECT id,workspace_id FROM environments WHERE workspace_id=?",
            workspace,
          ),
          gated(
            "DELETE FROM api_keys WHERE environment_id IN " + envs,
            workspace,
          ),
          gated(
            "DELETE FROM saved_views WHERE environment_id IN " + envs,
            workspace,
          ),
          gated("DELETE FROM environments WHERE workspace_id=?", workspace),
          gated("DELETE FROM workspace_plans WHERE workspace_id=?", workspace),
          gated("DELETE FROM organization WHERE id=?", workspace),
          ...(account
            ? [
                gated("DELETE FROM deviceCode WHERE userId=?", user),
                gated('DELETE FROM "user" WHERE id=?', user),
              ]
            : []),
        ]),
      catch: (error) => error,
    });
    return results[0]?.meta.changes === 1;
  }, failAs("Closure.commit"));
});

export const pending = Effect.fn("Closure.pending")(function* (
  db: ControlDatabase["Service"],
) {
  // The text key is independent of SQLite's rowid. Reinsert the oldest jobs
  // at the tail in the same statement that returns them. A crash or a full
  // batch of failures leaves every job retryable without blocking the next batch.
  const rows =
    yield* db.all(sql`INSERT OR REPLACE INTO pending_purges (environment_id, workspace_id)
    SELECT environment_id, workspace_id FROM pending_purges ORDER BY rowid LIMIT 25
    RETURNING environment_id AS environmentId, workspace_id AS workspaceId`);
  return yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({ environmentId: EnvironmentId, workspaceId: WorkspaceId }),
    ),
  )(rows);
}, failAs("Closure.pending"));
export const done = (db: ControlDatabase["Service"], id: EnvironmentId) =>
  db
    .delete(pendingPurges)
    .where(eq(pendingPurges.environmentId, id))
    .pipe(Effect.asVoid, failAs("Closure.done"));

export const owns = Effect.fn("Closure.owns")(function* (
  db: ControlDatabase["Service"],
  workspace: string,
  user: string,
) {
  const rows = yield* db.all(
    sql`SELECT 1 FROM member WHERE organizationId=${workspace} AND userId=${user} AND role='owner'`,
  );
  return rows.length === 1;
}, failAs("Closure.owns"));
