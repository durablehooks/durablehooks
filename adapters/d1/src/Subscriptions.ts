import {
  Account,
  sweepSize,
  SubscriptionRepository,
} from "@durablehooks/billing/application/SubscriptionRepository";
import { Catalog, PlanName } from "@durablehooks/billing/domain/Plan";
import {
  Details,
  empty,
  effective,
} from "@durablehooks/billing/domain/Subscription";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { sql } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";

const Row = Schema.Struct({
  workspace: Schema.String,
  plan: PlanName,
  details: Schema.NullOr(Schema.fromJsonString(Details)),
  revision: Schema.Int,
  pending: Schema.Int,
  checked: Schema.Int,
});
const Owner = Schema.Struct({ userId: Schema.String, email: Schema.String });
const Workspace = Schema.Struct({ workspace: Schema.String });

export const make = (
  db: ControlDatabase["Service"],
): SubscriptionRepository["Service"] => {
  const list = Effect.fn("Subscriptions.list")(function* (
    ids: readonly string[],
  ) {
    const rows = yield* db.all(
      sql`SELECT workspace_id workspace, plan, details, revision, pending, checked FROM workspace_plans WHERE workspace_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    );
    return (yield* Schema.decodeUnknownEffect(Schema.Array(Row))(rows)).map(
      (r) => ({ ...r, details: r.details ?? empty }),
    );
  }, failAs("Subscriptions.list"));
  return SubscriptionRepository.of({
    list,
    read: (workspace) =>
      list([workspace]).pipe(
        Effect.map(
          (rows) =>
            rows[0] ?? {
              workspace,
              plan: "free" as const,
              revision: -1,
              details: empty,
              pending: 0,
              checked: 0,
            },
        ),
      ),
    save: Effect.fn("Subscriptions.save")(function* (
      current: Account,
      next: Details,
      now: number,
    ) {
      const plan = effective(next, Catalog.standard, now).name;
      const data = JSON.stringify(next);
      const rows = yield* db.all(
        current.revision < 0
          ? sql`INSERT INTO workspace_plans(workspace_id,plan,updated_at,details,pending) VALUES(${current.workspace},${plan},${now},${data},1) ON CONFLICT DO NOTHING RETURNING revision`
          : sql`UPDATE workspace_plans SET plan=${plan},updated_at=${now},details=${data},pending=1,revision=revision+1 WHERE workspace_id=${current.workspace} AND revision=${current.revision} RETURNING revision`,
      );
      return rows.length === 1;
    }, failAs("Subscriptions.save")),
    pushed: (a) =>
      db
        .run(
          sql`UPDATE workspace_plans SET pending=0 WHERE workspace_id=${a.workspace} AND revision=${a.revision}`,
        )
        .pipe(Effect.asVoid, failAs("Subscriptions.pushed")),
    owners: (id) =>
      db
        .all(
          sql`SELECT u.id AS userId,u.email FROM "member" m JOIN "user" u ON m."userId"=u.id WHERE m."organizationId"=${id} AND (',' || replace(m.role,' ','') || ',') LIKE '%,owner,%' AND u."emailVerified"=1`,
        )
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Owner))),
          failAs("Subscriptions.owners"),
        ),
    environments: (id) =>
      db.all(sql`SELECT id FROM environments WHERE workspace_id=${id}`).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Array(Schema.Struct({ id: EnvironmentId })),
          ),
        ),
        Effect.map((rows) => rows.map((r) => r.id)),
        failAs("Subscriptions.environments"),
      ),
    receive: (id, workspace, now) =>
      db
        .all(
          sql`INSERT OR IGNORE INTO billing_receipts(id,workspace_id,received) VALUES(${id},${workspace},${now}) RETURNING id`,
        )
        .pipe(
          Effect.map((rows) => rows.length === 1),
          failAs("Subscriptions.receive"),
        ),
    due: (at, after = "") =>
      db
        .all(
          sql`SELECT workspace FROM (
 SELECT workspace_id workspace, min(received) due FROM billing_receipts WHERE done=0 GROUP BY workspace_id
 UNION ALL SELECT workspace_id workspace,checked due FROM workspace_plans WHERE pending=1 OR checked<=${at - 3600000} OR json_extract(details,'$.grant.until')<=${at} OR json_extract(details,'$.grace.until')<=${at}
 UNION ALL SELECT id workspace,0 due FROM "organization" WHERE NOT EXISTS (SELECT 1 FROM workspace_plans WHERE workspace_id="organization".id)
 ) JOIN "organization" o ON o.id=workspace WHERE workspace>${after} AND NOT EXISTS (SELECT 1 FROM workspace_plans p WHERE p.workspace_id=workspace AND p.lease>=${at}) GROUP BY workspace ORDER BY workspace LIMIT ${sweepSize}`,
        )
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Workspace))),
          Effect.map((rows) => rows.map((r) => r.workspace)),
          Effect.tap((ids) =>
            db.run(
              sql`UPDATE workspace_plans SET lease=max(lease,${at}) WHERE workspace_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
            ),
          ),
          failAs("Subscriptions.due"),
        ),
    finish: (workspace, through) =>
      db
        .run(
          sql`UPDATE billing_receipts SET done=1 WHERE workspace_id=${workspace} AND received<${through}`,
        )
        .pipe(
          Effect.andThen(
            db.run(
              sql`UPDATE workspace_plans SET checked=${through} WHERE workspace_id=${workspace}`,
            ),
          ),
          Effect.asVoid,
          failAs("Subscriptions.finish"),
        ),
  });
};
export const layer = Layer.effect(
  SubscriptionRepository,
  Effect.map(ControlDatabase, make),
);
