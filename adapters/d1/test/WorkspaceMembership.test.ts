/**
 * Workspaces and members read from the sign-in system's own tables, on
 * SQLite in memory. The tables are made here by hand, in the shape Better
 * Auth's migration gives them on D1 (dates in columns of type `date`), and
 * filled the way it writes them: dates as ISO 8601 text. The one workspace
 * whose member joined in milliseconds is how a driver that keeps dates as
 * numbers would store it, which the reads must take too. A database holds
 * one or the other, never both: SQLite orders every number before any text.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as WorkspaceMembership from "../src/WorkspaceMembership.ts";
import { TestDatabase } from "./support.ts";

const mara = UserId.make("user_mara");
const tomas = UserId.make("user_tomas");
const ines = UserId.make("user_ines");
const acme = WorkspaceId.make("org_acme");
const globex = WorkspaceId.make("org_globex");
const initech = WorkspaceId.make("org_initech");

/** Better Auth's tables as its migration makes them, with some people in. */
const signInTables = Effect.gen(function* () {
  const db = yield* ControlDatabase;
  for (const statement of [
    sql`create table "user" ("id" text primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null)`,
    sql`create table "organization" ("id" text primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text)`,
    sql`create table "member" ("id" text primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null, "createdAt" date not null)`,
    sql`insert into "user" values
      ('user_mara', 'Mara', 'mara@example.com', 1, null, '2026-11-01T09:00:00.000Z', '2026-11-01T09:00:00.000Z'),
      ('user_tomas', 'Tomas', 'tomas@example.com', 1, null, '2026-11-02T09:00:00.000Z', '2026-11-02T09:00:00.000Z'),
      ('user_ines', 'Ines', 'ines@example.com', 1, null, '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z')`,
    // Created out of order, so the order read back is the order in time.
    sql`insert into "organization" values
      ('org_globex', 'Globex', 'ws-globex', null, '2026-11-20T10:00:00.000Z', null),
      ('org_acme', 'Acme', 'ws-acme', null, '2026-11-10T10:00:00.000Z', null),
      ('org_initech', 'Initech', 'ws-initech', null, '2026-11-15T10:00:00.000Z', null)`,
    sql`insert into "member" values
      ('mem_1', 'org_acme', 'user_mara', 'owner', '2026-11-10T10:00:00.000Z'),
      ('mem_2', 'org_globex', 'user_mara', 'member', '2026-11-21T10:00:00.000Z'),
      ('mem_3', 'org_acme', 'user_ines', 'member', '2026-11-12T08:30:00.000Z'),
      ('mem_4', 'org_acme', 'user_tomas', 'admin', '2026-11-11T10:00:00.000Z'),
      ('mem_5', 'org_initech', 'user_tomas', 'owner', ${Date.UTC(2026, 10, 15, 10)})`,
  ]) {
    yield* db.run(statement);
  }
  return yield* WorkspaceMembership.make;
});

describe("WorkspaceMembership", () => {
  it.effect("a person's workspaces, oldest first, and no one else's", () =>
    Effect.gen(function* () {
      const membership = yield* signInTables;

      const maras = yield* membership.listFor(mara);
      const tomass = yield* membership.listFor(tomas);
      const nobodys = yield* membership.listFor(UserId.make("user_nobody"));

      expect(maras.map(({ id, name }) => ({ id, name }))).toEqual([
        { id: acme, name: "Acme" },
        { id: globex, name: "Globex" },
      ]);
      expect(tomass.map(({ id }) => id)).toEqual([acme, initech]);
      expect(nobodys).toEqual([]);
    }).pipe(Effect.provide(TestDatabase)),
  );

  it.effect("whether a person is in a workspace", () =>
    Effect.gen(function* () {
      const membership = yield* signInTables;

      expect(yield* membership.isMember(mara, acme)).toBe(true);
      expect(yield* membership.isMember(mara, initech)).toBe(false);
      expect(yield* membership.isMember(ines, globex)).toBe(false);
      expect(
        yield* membership.isMember(mara, WorkspaceId.make("org_nowhere")),
      ).toBe(false);
    }).pipe(Effect.provide(TestDatabase)),
  );

  it.effect(
    "a workspace's members in the order they joined, with who they are",
    () =>
      Effect.gen(function* () {
        const membership = yield* signInTables;

        const members = yield* membership.membersOf(acme, 10);

        expect(
          members.map(({ userId, name, email, role, joinedAt }) => ({
            userId,
            name,
            email,
            role,
            joinedAt: DateTime.formatIso(joinedAt),
          })),
        ).toEqual([
          {
            userId: mara,
            name: "Mara",
            email: "mara@example.com",
            role: "owner",
            joinedAt: "2026-11-10T10:00:00.000Z",
          },
          {
            userId: tomas,
            name: "Tomas",
            email: "tomas@example.com",
            role: "admin",
            joinedAt: "2026-11-11T10:00:00.000Z",
          },
          {
            userId: ines,
            name: "Ines",
            email: "ines@example.com",
            role: "member",
            joinedAt: "2026-11-12T08:30:00.000Z",
          },
        ]);
      }).pipe(Effect.provide(TestDatabase)),
  );

  it.effect("a date stored in milliseconds reads as the same time", () =>
    Effect.gen(function* () {
      const membership = yield* signInTables;

      const members = yield* membership.membersOf(initech, 10);

      expect(members.map(({ userId }) => userId)).toEqual([tomas]);
      expect(members[0]?.joinedAt).toEqual(
        DateTime.makeUnsafe("2026-11-15T10:00:00Z"),
      );
    }).pipe(Effect.provide(TestDatabase)),
  );

  it.effect("a workspace's members stop at the limit", () =>
    Effect.gen(function* () {
      const membership = yield* signInTables;

      const members = yield* membership.membersOf(acme, 2);

      expect(members.map(({ userId }) => userId)).toEqual([mara, tomas]);
    }).pipe(Effect.provide(TestDatabase)),
  );
});
