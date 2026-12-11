/**
 * Tenancy's `WorkspaceSizes` on the control database: our `environments`,
 * and the sign-in system's `member` and `invitation`, read as they are
 * stored. Each method is one statement, as D1 needs.
 *
 * An invitation's expiry is ISO 8601 text, as Better Auth writes dates on
 * SQLite (`authTables.ts`), which sorts as time does, so it is compared
 * with `now` written the same way. A role may be several, separated by
 * commas, as the sign-in system stores them (`WorkspaceRole.highest`), so
 * an owner is any member whose roles include `owner`.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);
const decodeSeats = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ members: Schema.Number, pending: Schema.Number }),
  ]),
);
const decodeOwned = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ workspaceId: WorkspaceId })),
);

export const layer = Layer.effect(
  WorkspaceSizes,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const sharedEnvironments = Effect.fn("WorkspaceSizes.sharedEnvironments")(
      function* (workspaceId: WorkspaceId) {
        const [row] = yield* decodeCount(
          yield* db.all(
            sql`SELECT count(*) AS "count" FROM environments WHERE workspace_id = ${workspaceId} AND local_to IS NULL`,
          ),
        ).pipe(Effect.orDie);
        return row.count;
      },
      failAs("WorkspaceSizes.sharedEnvironments"),
    );

    const seats = Effect.fn("WorkspaceSizes.seats")(function* (
      workspaceId: WorkspaceId,
      now: DateTime.Utc,
      except?: string,
    ) {
      const [row] = yield* decodeSeats(
        yield* db.all(
          sql`SELECT (SELECT count(*) FROM "member" WHERE "organizationId" = ${workspaceId}) AS "members", (SELECT count(*) FROM "invitation" WHERE "organizationId" = ${workspaceId} AND "status" = 'pending' AND "expiresAt" > ${DateTime.formatIso(now)} AND lower("email") <> ${(except ?? "").toLowerCase()}) AS "pending"`,
        ),
      ).pipe(Effect.orDie);
      return { members: row.members, pending: row.pending };
    }, failAs("WorkspaceSizes.seats"));

    const ownedBy = Effect.fn("WorkspaceSizes.ownedBy")(function* (
      userId: UserId,
    ) {
      const rows = yield* decodeOwned(
        yield* db.all(
          sql`SELECT "organizationId" AS "workspaceId" FROM "member" WHERE "userId" = ${userId} AND (',' || replace("role", ' ', '') || ',') LIKE '%,owner,%'`,
        ),
      ).pipe(Effect.orDie);
      return rows.map((row) => row.workspaceId);
    }, failAs("WorkspaceSizes.ownedBy"));

    return WorkspaceSizes.of({ sharedEnvironments, seats, ownedBy });
  }),
);
