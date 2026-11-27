/**
 * Reads workspaces and membership straight from the sign-in system's tables.
 * Creating a workspace is not here: that is the sign-in system's to do, and
 * the Worker that hosts it supplies that half of `WorkspaceRepository`.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { and, asc, eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { member, organization } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";

const decodeWorkspaces = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: WorkspaceId, name: Schema.String })),
);

export const make = Effect.gen(function* () {
  const db = yield* ControlDatabase;

  const listFor = Effect.fn("WorkspaceRepository.listFor")(function* (
    userId: UserId,
  ) {
    const rows = yield* db
      .select({ id: organization.id, name: organization.name })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, userId))
      .orderBy(asc(organization.createdAt));
    const decoded = yield* decodeWorkspaces(rows);
    return decoded.map((row) => new Workspace(row));
  }, failAs("WorkspaceRepository.listFor"));

  const isMember = Effect.fn("WorkspaceRepository.isMember")(function* (
    userId: UserId,
    workspaceId: WorkspaceId,
  ) {
    const rows = yield* db
      .select({ id: member.id })
      .from(member)
      .where(
        and(eq(member.userId, userId), eq(member.organizationId, workspaceId)),
      )
      .limit(1);
    return rows.length > 0;
  }, failAs("WorkspaceRepository.isMember"));

  return { listFor, isMember };
});
