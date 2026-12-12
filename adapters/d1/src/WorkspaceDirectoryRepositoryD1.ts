/**
 * `WorkspaceDirectoryRepository` on the control database: every workspace,
 * read from the sign-in system's `organization` table, with how many
 * members it has (its `member` table) and how many environments (our
 * `environments`), in one statement each.
 *
 * Lists are newest first by when the workspace was made, with the
 * identifier to break ties; a page's cursor is the last workspace's
 * identifier, whose place is looked up inside the same statement.
 *
 * A workspace's members are read with the marks an operator judges an
 * account by (disabled, last active), from subqueries of the same
 * statement, as `PeopleRepositoryD1` reads a person.
 *
 * Several workspaces by identifier (`findMany`) go as one JSON text value,
 * read with `json_each`, as `OwnersD1.ts` sends its lists: D1 binds at most
 * 100 values to a statement, in one statement however long. Counting is
 * one statement, and compares the sign-in system's
 * dates as the text they are stored as, which for ISO 8601 in UTC is their
 * order in time.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceMemberEntry } from "@durablehooks/tenancy/domain/WorkspaceMemberEntry";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { and, asc, desc, eq, type SQL, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { member, organization, StoredDate, user } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import { disabledAccounts } from "./schema.ts";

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

const decodeMembers = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      userId: UserId,
      email: Schema.String,
      role: Schema.String,
      disabledAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
      lastActiveAt: Schema.NullOr(StoredDate),
    }),
  ),
);

const toSummaries = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row) => new WorkspaceSummary(row)),
  );

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ total: Schema.Int, created: Schema.Int })),
);

const columns = {
  id: organization.id,
  name: organization.name,
  createdAt: organization.createdAt,
  memberCount:
    sql`(select count(*) from "member" where "member"."organizationId" = "organization"."id")`.mapWith(
      Number,
    ),
  environmentCount:
    sql`(select count(*) from "environments" where "environments"."workspace_id" = "organization"."id")`.mapWith(
      Number,
    ),
};

export const layer = Layer.effect(
  WorkspaceDirectoryRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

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

    const findMany = Effect.fn("WorkspaceDirectoryRepository.findMany")(
      function* (ids: ReadonlyArray<WorkspaceId>) {
        if (ids.length === 0) {
          return [];
        }
        const rows = yield* db
          .select(columns)
          .from(organization)
          .where(
            sql`${organization.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
          );
        return yield* toSummaries(rows);
      },
      failAs("WorkspaceDirectoryRepository.findMany"),
    );

    const count = Effect.fn("WorkspaceDirectoryRepository.count")(
      function* (query: { readonly createdSince: DateTime.Utc }) {
        const rows = yield* decodeCount(
          yield* db.all(
            sql`SELECT count(*) AS "total", coalesce(sum(${organization.createdAt} >= ${DateTime.formatIso(query.createdSince)}), 0) AS "created" FROM ${organization}`,
          ),
        );
        return rows[0] ?? { total: 0, created: 0 };
      },
      failAs("WorkspaceDirectoryRepository.count"),
    );

    const membersOf = Effect.fn("WorkspaceDirectoryRepository.membersOf")(
      function* (id: WorkspaceId, limit: number) {
        // Joined and subqueried, not read by a list of members: one
        // statement binding two values, however many members there are.
        const rows = yield* db
          .select({
            userId: member.userId,
            email: user.email,
            role: member.role,
            disabledAt: disabledAccounts.disabledAt,
            lastActiveAt: sql`(select max("session"."updatedAt") from "session" where "session"."userId" = "member"."userId")`,
          })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .leftJoin(
            disabledAccounts,
            eq(disabledAccounts.userId, member.userId),
          )
          .where(eq(member.organizationId, id))
          .orderBy(asc(member.createdAt), asc(member.id))
          .limit(limit);
        const decoded = yield* decodeMembers(rows);
        return decoded.map((row) => new WorkspaceMemberEntry(row));
      },
      failAs("WorkspaceDirectoryRepository.membersOf"),
    );

    return WorkspaceDirectoryRepository.of({
      list,
      find,
      findMany,
      count,
      membersOf,
    });
  }),
);
