/**
 * `WorkspaceDirectoryRepository` on the control database: every workspace,
 * read from the sign-in system's `organization` table, with how many
 * members it has (its `member` table) and how many environments (our
 * `environments`), in one statement each.
 *
 * Lists are newest first by when the workspace was made, with the
 * identifier to break ties; a page's cursor is the last workspace's
 * identifier, whose place is looked up inside the same statement.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { Effect, Layer, Option, Schema } from "effect";
import { organization, StoredDate } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import * as WorkspaceMembership from "./WorkspaceMembership.ts";

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: WorkspaceId,
      name: Schema.String,
      createdAt: StoredDate,
      memberCount: Schema.Int,
      environmentCount: Schema.Int,
    }),
  ),
);

const toSummaries = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row) => new WorkspaceSummary(row)),
  );

const columns = {
  id: organization.id,
  name: organization.name,
  createdAt: organization.createdAt,
  memberCount: sql`(select count(*) from "member" where "member"."organizationId" = "organization"."id")`,
  environmentCount: sql`(select count(*) from "environments" where "environments"."workspace_id" = "organization"."id")`,
};

export const layer = Layer.effect(
  WorkspaceDirectoryRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    const { membersOf } = yield* WorkspaceMembership.make;

    const list = Effect.fn("WorkspaceDirectoryRepository.list")(
      function* (query: {
        readonly limit: number;
        readonly before: WorkspaceId | undefined;
        readonly nameContains: string | undefined;
      }) {
        const conditions: Array<SQL> = [];
        if (query.before !== undefined) {
          conditions.push(
            sql`("organization"."createdAt", "organization"."id") < (select "after"."createdAt", "after"."id" from "organization" as "after" where "after"."id" = ${query.before})`,
          );
        }
        if (query.nameContains !== undefined) {
          // `instr`, not `like`, so `%` and `_` in the fragment are literal.
          conditions.push(
            sql`instr(lower(${organization.name}), ${query.nameContains.toLowerCase()}) > 0`,
          );
        }
        const rows = yield* db
          .select(columns)
          .from(organization)
          .where(and(...conditions))
          .orderBy(desc(organization.createdAt), desc(organization.id))
          .limit(query.limit);
        return yield* toSummaries(rows);
      },
      failAs("WorkspaceDirectoryRepository.list"),
    );

    const find = Effect.fn("WorkspaceDirectoryRepository.find")(function* (
      id: WorkspaceId,
    ) {
      const rows = yield* db
        .select(columns)
        .from(organization)
        .where(eq(organization.id, id))
        .limit(1);
      return Option.fromNullishOr((yield* toSummaries(rows))[0]);
    }, failAs("WorkspaceDirectoryRepository.find"));

    return WorkspaceDirectoryRepository.of({
      list,
      find,
      membersOf: (id, limit) => membersOf(id, limit),
    });
  }),
);
