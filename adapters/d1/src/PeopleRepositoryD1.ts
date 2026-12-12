/**
 * `PeopleRepository` on the control database: people's accounts, read from
 * the sign-in system's tables beside our `disabled_accounts`, and their
 * sessions ended by deleting the sign-in system's rows.
 *
 * Every method is one statement, so a person's workspace count, whether
 * they are disabled and when they were last active come from subqueries of
 * the one that reads them. Lists are newest first by when the account was
 * made, with the identifier to break ties; a page's cursor is the last
 * person's identifier, whose place is looked up inside the same statement.
 * Counting compares the sign-in system's dates as the text they are stored
 * as, which for ISO 8601 in UTC is their order in time.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import type { Operator } from "@durablehooks/tenancy/domain/Operator";
import { Person, PersonSession } from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  member,
  organization,
  session,
  StoredDate,
  user,
} from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import { disabledAccounts } from "./schema.ts";

const PersonRow = Schema.Struct({
  id: UserId,
  name: Schema.String,
  email: Schema.String,
  createdAt: StoredDate,
  workspaceCount: Schema.Int,
  disabledAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  lastActiveAt: Schema.NullOr(StoredDate),
});

const decodePeople = Schema.decodeUnknownEffect(Schema.Array(PersonRow));

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ total: Schema.Int, created: Schema.Int })),
);

const toPeople = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodePeople(rows), (decoded) =>
    decoded.map((row) => new Person(row)),
  );

const decodeWorkspaces = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      workspaceId: WorkspaceId,
      name: Schema.String,
      role: Schema.String,
    }),
  ),
);

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      createdAt: StoredDate,
      expiresAt: StoredDate,
      userAgent: Schema.NullOr(Schema.String),
    }),
  ),
);

/** The columns a person is read with. */
const personColumns = {
  id: user.id,
  name: user.name,
  email: user.email,
  createdAt: user.createdAt,
  workspaceCount:
    sql`(select count(*) from "member" where "member"."userId" = "user"."id")`.mapWith(
      Number,
    ),
  disabledAt: disabledAccounts.disabledAt,
  lastActiveAt: sql`(select max("session"."updatedAt") from "session" where "session"."userId" = "user"."id")`,
};

const decodeDomains = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ domain: Schema.String, count: Schema.Int })),
);

export const layer = Layer.effect(
  PeopleRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const people = () =>
      db
        .select(personColumns)
        .from(user)
        .leftJoin(disabledAccounts, eq(disabledAccounts.userId, user.id));

    const list = Effect.fn("PeopleRepository.list")(function* (query: {
      readonly limit: number;
      readonly before: UserId | undefined;
      readonly emailContains: string | undefined;
    }) {
      const conditions: Array<SQL> = [];
      if (query.before !== undefined) {
        conditions.push(
          sql`("user"."createdAt", "user"."id") < (select "after"."createdAt", "after"."id" from "user" as "after" where "after"."id" = ${query.before})`,
        );
      }
      if (query.emailContains !== undefined) {
        // `instr`, not `like`, so `%` and `_` in the fragment are literal.
        conditions.push(
          sql`instr(lower(${user.email}), ${query.emailContains.toLowerCase()}) > 0`,
        );
      }
      const rows = yield* people()
        .where(and(...conditions))
        .orderBy(desc(user.createdAt), desc(user.id))
        .limit(query.limit);
      return yield* toPeople(rows);
    }, failAs("PeopleRepository.list"));

    const find = Effect.fn("PeopleRepository.find")(function* (id: UserId) {
      const rows = yield* people().where(eq(user.id, id)).limit(1);
      return Option.fromNullishOr((yield* toPeople(rows))[0]);
    }, failAs("PeopleRepository.find"));

    const count = Effect.fn("PeopleRepository.count")(function* (query: {
      readonly createdSince: DateTime.Utc;
    }) {
      const rows = yield* decodeCount(
        yield* db.all(
          sql`SELECT count(*) AS "total", coalesce(sum(${user.createdAt} >= ${DateTime.formatIso(query.createdSince)}), 0) AS "created" FROM ${user}`,
        ),
      );
      return rows[0] ?? { total: 0, created: 0 };
    }, failAs("PeopleRepository.count"));

    const signUpsByDomain = Effect.fn("PeopleRepository.signUpsByDomain")(
      function* (query: {
        readonly from: DateTime.Utc;
        readonly until: DateTime.Utc;
        readonly atLeast: number;
      }) {
        // Better Auth's dates are ISO text, which compares in time order.
        return yield* decodeDomains(
          yield* db.all(
            sql`SELECT lower(substr(${user.email}, instr(${user.email}, '@') + 1)) AS "domain", count(*) AS "count" FROM ${user} WHERE ${user.createdAt} >= ${DateTime.formatIso(query.from)} AND ${user.createdAt} < ${DateTime.formatIso(query.until)} GROUP BY 1 HAVING count(*) >= ${query.atLeast} ORDER BY 2 DESC, 1`,
          ),
        );
      },
      failAs("PeopleRepository.signUpsByDomain"),
    );

    const findByEmails = Effect.fn("PeopleRepository.findByEmails")(function* (
      emails: ReadonlyArray<string>,
    ) {
      if (emails.length === 0) {
        return [];
      }
      const rows = yield* people().where(
        inArray(sql`lower(${user.email})`, [...emails]),
      );
      return yield* toPeople(rows);
    }, failAs("PeopleRepository.findByEmails"));

    const workspacesOf = Effect.fn("PeopleRepository.workspacesOf")(function* (
      id: UserId,
    ) {
      const rows = yield* db
        .select({
          workspaceId: organization.id,
          name: organization.name,
          role: member.role,
        })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(eq(member.userId, id))
        .orderBy(asc(member.createdAt), asc(member.id));
      return yield* decodeWorkspaces(rows);
    }, failAs("PeopleRepository.workspacesOf"));

    const sessionsOf = Effect.fn("PeopleRepository.sessionsOf")(function* (
      id: UserId,
      limit: number,
    ) {
      // Never the token: what an operator is shown cannot be used to act
      // as the person.
      const rows = yield* db
        .select({
          createdAt: session.createdAt,
          expiresAt: session.expiresAt,
          userAgent: session.userAgent,
        })
        .from(session)
        .where(eq(session.userId, id))
        .orderBy(desc(session.createdAt), desc(session.id))
        .limit(limit);
      const decoded = yield* decodeSessions(rows);
      // The sign-in system writes an empty user agent when there is none.
      return decoded.map(
        (row) =>
          new PersonSession({
            ...row,
            userAgent: row.userAgent === "" ? null : row.userAgent,
          }),
      );
    }, failAs("PeopleRepository.sessionsOf"));

    const endSessions = Effect.fn("PeopleRepository.endSessions")(function* (
      id: UserId,
    ) {
      const ended = yield* db
        .delete(session)
        .where(eq(session.userId, id))
        .returning({ id: session.id });
      return ended.length;
    }, failAs("PeopleRepository.endSessions"));

    const disable = Effect.fn("PeopleRepository.disable")(function* (input: {
      readonly id: UserId;
      readonly at: DateTime.Utc;
      readonly by: Operator;
    }) {
      yield* db
        .insert(disabledAccounts)
        .values({
          userId: input.id,
          disabledAt: DateTime.toEpochMillis(input.at),
          disabledByUserId: input.by.userId,
          disabledByEmail: input.by.email,
        })
        .onConflictDoNothing();
    }, failAs("PeopleRepository.disable"));

    const enable = Effect.fn("PeopleRepository.enable")(function* (id: UserId) {
      const enabled = yield* db
        .delete(disabledAccounts)
        .where(eq(disabledAccounts.userId, id))
        .returning({ userId: disabledAccounts.userId });
      return enabled.length > 0;
    }, failAs("PeopleRepository.enable"));

    const isDisabled = Effect.fn("PeopleRepository.isDisabled")(function* (
      id: UserId,
    ) {
      const rows = yield* db
        .select({ userId: disabledAccounts.userId })
        .from(disabledAccounts)
        .where(eq(disabledAccounts.userId, id))
        .limit(1);
      return rows.length > 0;
    }, failAs("PeopleRepository.isDisabled"));

    return PeopleRepository.of({
      list,
      find,
      count,
      signUpsByDomain,
      findByEmails,
      workspacesOf,
      sessionsOf,
      endSessions,
      disable,
      enable,
      isDisabled,
    });
  }),
);
