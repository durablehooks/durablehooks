/**
 * Reads workspaces and membership straight from the sign-in system's tables.
 * Creating a workspace is not here: that is the sign-in system's to do, and
 * the Worker that hosts it supplies that half of `WorkspaceRepository`.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { and, asc, eq } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { member, organization, StoredDate, user } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";

const decodeWorkspaces = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: WorkspaceId, name: Schema.String })),
);

const decodeMembers = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      userId: UserId,
      name: Schema.String,
      email: Schema.String,
      role: Schema.String,
      joinedAt: StoredDate,
    }),
  ),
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

  const roleOf = Effect.fn("WorkspaceRepository.roleOf")(function* (
    userId: UserId,
    workspaceId: WorkspaceId,
  ) {
    const rows = yield* db
      .select({ role: member.role })
      .from(member)
      .where(
        and(eq(member.userId, userId), eq(member.organizationId, workspaceId)),
      )
      .limit(1);
    return Option.map(Option.fromUndefinedOr(rows[0]), (row) => row.role);
  }, failAs("WorkspaceRepository.roleOf"));

  const membersOf = Effect.fn("WorkspaceRepository.membersOf")(function* (
    workspaceId: WorkspaceId,
    limit: number,
  ) {
    const rows = yield* db
      .select({
        userId: member.userId,
        name: user.name,
        email: user.email,
        role: member.role,
        joinedAt: member.createdAt,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, workspaceId))
      .orderBy(asc(member.createdAt), asc(member.id))
      .limit(limit);
    const decoded = yield* decodeMembers(rows);
    return decoded.map((row) => new Member(row));
  }, failAs("WorkspaceRepository.membersOf"));

  return { listFor, isMember, roleOf, membersOf };
});
