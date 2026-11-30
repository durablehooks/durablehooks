/**
 * The control plane's reads that take an operator from one thing to the
 * next, run for real against SQLite in memory with Better Auth's tables
 * beside ours: the find, a workspace's members with their marks, and a
 * person's workspaces with their environments. None of them is logged.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Find } from "@durablehooks/tenancy/application/Find";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import { People } from "@durablehooks/tenancy/application/People";
import { TenantDirectory } from "@durablehooks/tenancy/application/TenantDirectory";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { entryOf } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { controlPlaneLayer, operator, signInSystem } from "./support.ts";

const start = Date.UTC(2026, 10, 28, 12, 0, 0);
const hour = 3_600_000;

/** An environment's identifier from a number, sorting as the numbers do. */
const environmentId = (n: number) =>
  EnvironmentId.make(`env_01JDK3V8Q2Z5X7W9B4N6M${String(n).padStart(5, "0")}`);

const environment = (
  n: number,
  workspaceId: string,
  overrides: Partial<ConstructorParameters<typeof Environment>[0]> = {},
) =>
  new Environment({
    id: environmentId(n),
    workspaceId: WorkspaceId.make(workspaceId),
    slug: EnvironmentSlug.make(`a${String(n).padStart(11, "0")}`),
    name: `environment-${n}`,
    createdAt: DateTime.makeUnsafe(start + n),
    suspendedAt: null,
    machine: null,
    localTo: null,
    ...overrides,
  });

const production = environment(1, "org_acme", { name: "production" });
const staging = environment(2, "org_acme", {
  name: "staging",
  // Never shown to an operator, so never in a hit.
  machine: new LinkedMachine({
    name: "Mara-Laptop-7f3a",
    connectedAt: DateTime.makeUnsafe(start),
  }),
  localTo: UserId.make("user_mara"),
});
const globexMain = environment(3, "org_globex", { name: "main" });

const secret = "dh_Qm9vbXNoYWthbGFrYS1ib29tc2hha2FsYWthLWJvb20";

/**
 * Mara (Acme's owner), Tomas (in both) and the operator; Acme and Globex
 * with an environment or two; a key in Acme's production and Globex's
 * main whose secrets start alike.
 */
const directory = Effect.gen(function* () {
  for (const [id, email, name, at] of [
    ["user_mara", "mara@example.test", "Mara", start],
    ["user_tomas", "tomas@globex.test", "Tomas", start + hour],
    ["user_operator", "operator@example.test", "Operator", start + 2 * hour],
  ] as const) {
    yield* signInSystem.user({ id, email, name, at });
  }
  yield* signInSystem.organization({ id: "org_acme", name: "Acme", at: start });
  yield* signInSystem.organization({
    id: "org_globex",
    name: "Globex",
    at: start + hour,
  });
  for (const [organizationId, userId, role, at] of [
    ["org_acme", "user_mara", "owner", start],
    ["org_acme", "user_tomas", "member", start + hour],
    ["org_globex", "user_tomas", "owner", start + hour],
  ] as const) {
    yield* signInSystem.member({ organizationId, userId, role, at });
  }
  const environments = yield* EnvironmentRepository;
  for (const each of [production, staging, globexMain]) {
    yield* environments.add(each);
  }
  const keys = yield* ApiKeyRepository;
  const issue = (id: string, of: Environment, text: string) =>
    keys.add(
      ApiKey.issue({
        id: ApiKeyId.make(id),
        environmentId: of.id,
        name: "ci",
        secret: Redacted.make(text),
        at: DateTime.makeUnsafe(start),
      }),
      `hash-${id}`,
    );
  yield* issue("key_01JDK3V8Q2Z5X7W9B4N6M0R1TA", production, secret);
  yield* issue(
    "key_01JDK3V8Q2Z5X7W9B4N6M0R1TB",
    globexMain,
    "dh_Qm9vYm9vYm9vYm9vYm9vYm9vYm9vYm9vYm9vYm9vYm8",
  );
});

/** What a find answers, as plain values, in order. */
const found = (text: string) =>
  Effect.gen(function* () {
    const find = yield* Find;
    const result = yield* find.find(operator, text);
    return {
      reading: result.reading,
      hits: result.hits.map((hit) => ({ ...hit })),
    };
  });

describe("Find", () => {
  it.effect("an environment's identifier answers that environment", () =>
    Effect.gen(function* () {
      yield* directory;

      expect(yield* found(` ${production.id} `)).toEqual({
        reading: "EnvironmentId",
        hits: [
          {
            _tag: "Environment",
            environmentId: production.id,
            slug: production.slug,
            name: "production",
            workspaceId: production.workspaceId,
            workspaceName: "Acme",
            matched: "id",
          },
        ],
      });
      expect(yield* found(environmentId(99))).toEqual({
        reading: "EnvironmentId",
        hits: [],
      });
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a slug and an ingest address answer their environment, saying which it was",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const bySlug = yield* found(globexMain.slug);
        const byUrl = yield* found(
          `https://in.example.test/in/${globexMain.slug}/stripe`,
        );
        const byPath = yield* found(`/in/${globexMain.slug}`);

        expect(bySlug.reading).toBe("Slug");
        expect(bySlug.hits).toMatchObject([
          {
            environmentId: globexMain.id,
            workspaceName: "Globex",
            matched: "slug",
          },
        ]);
        expect(byUrl.reading).toBe("IngestAddress");
        expect(byUrl.hits).toMatchObject([
          { environmentId: globexMain.id, matched: "ingest-address" },
        ]);
        expect(byPath.hits).toEqual(byUrl.hits);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a key's identifier or hint answers the environments it belongs to; a whole secret is never looked up",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const byId = yield* found("key_01JDK3V8Q2Z5X7W9B4N6M0R1TB");
        const byHint = yield* found(`${secret.slice(0, 9)}…`);
        const byShorterHint = yield* found(secret.slice(0, 6));
        const bySecret = yield* found(secret);
        const byHeader = yield* found(`Bearer ${secret}`);

        expect(byId.hits).toMatchObject([
          { environmentId: globexMain.id, matched: "key" },
        ]);
        expect(byHint).toMatchObject({
          reading: "KeyHint",
          hits: [{ environmentId: production.id, matched: "key" }],
        });
        // `dh_Qm9` starts both keys' hints: both environments, oldest first.
        expect(
          byShorterHint.hits.map((hit) =>
            hit._tag === "Environment" ? hit.environmentId : null,
          ),
        ).toEqual([production.id, globexMain.id]);
        expect(bySecret).toEqual({ reading: "Secret", hits: [] });
        expect(byHeader).toEqual({ reading: "Secret", hits: [] });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "text finds people by a fragment of their address and workspaces by a fragment of their name",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const byAddress = yield* found("GLOBEX.test");
        const byName = yield* found("acm");
        const byBoth = yield* found("globex");
        const nothing = yield* found("nobody-at-all");

        expect(byAddress).toEqual({
          reading: "Text",
          hits: [
            {
              _tag: "Person",
              userId: UserId.make("user_tomas"),
              email: "tomas@globex.test",
              name: "Tomas",
            },
          ],
        });
        expect(byName.hits).toEqual([
          {
            _tag: "Workspace",
            workspaceId: WorkspaceId.make("org_acme"),
            name: "Acme",
          },
        ]);
        expect(byBoth.hits.map((hit) => hit._tag)).toEqual([
          "Person",
          "Workspace",
        ]);
        expect(nothing).toEqual({ reading: "Text", hits: [] });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "the sign-in system's identifiers are tried exactly, and each thing is answered once",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const person = yield* found("user_mara");
        const workspace = yield* found("org_globex");

        expect(person.hits).toEqual([
          {
            _tag: "Person",
            userId: UserId.make("user_mara"),
            email: "mara@example.test",
            name: "Mara",
          },
        ]);
        expect(workspace.hits).toEqual([
          {
            _tag: "Workspace",
            workspaceId: WorkspaceId.make("org_globex"),
            name: "Globex",
          },
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "text shaped like a slug that is no environment's is searched for as text",
    () =>
      Effect.gen(function* () {
        yield* directory;
        // Twelve characters of the slug's alphabet, and a name.
        yield* signInSystem.organization({
          id: "org_badgers",
          name: "Staffbadgers",
          at: start + 3 * hour,
        });

        const result = yield* found("staffbadgers");

        expect(result).toEqual({
          reading: "Slug",
          hits: [
            {
              _tag: "Workspace",
              workspaceId: WorkspaceId.make("org_badgers"),
              name: "Staffbadgers",
            },
          ],
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an exact identifier takes one of the five places, and comes first",
    () =>
      Effect.gen(function* () {
        // A person and a workspace whose identifiers are also in five
        // others' addresses and names.
        yield* signInSystem.user({
          id: "exact",
          email: "someone@example.test",
          at: start,
        });
        yield* signInSystem.organization({
          id: "exact",
          name: "Somewhere",
          at: start,
        });
        for (let n = 0; n < 5; n++) {
          yield* signInSystem.user({
            id: `user_${n}`,
            email: `exact-${n}@example.test`,
            at: start + n + 1,
          });
          yield* signInSystem.organization({
            id: `org_${n}`,
            name: `Exact ${n}`,
            at: start + n + 1,
          });
        }

        const result = yield* found("exact");
        const people = result.hits.filter((hit) => hit._tag === "Person");
        const workspaces = result.hits.filter(
          (hit) => hit._tag === "Workspace",
        );

        expect(people).toHaveLength(5);
        expect(people[0]).toMatchObject({ userId: "exact" });
        expect(workspaces).toHaveLength(5);
        expect(workspaces[0]).toMatchObject({ workspaceId: "exact" });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("a search answers at most five people and five workspaces", () =>
    Effect.gen(function* () {
      for (let n = 0; n < 7; n++) {
        yield* signInSystem.user({
          id: `user_${n}`,
          email: `many-${n}@example.test`,
          at: start + n,
        });
        yield* signInSystem.organization({
          id: `org_${n}`,
          name: `Many ${n}`,
          at: start + n,
        });
      }

      const result = yield* found("many");

      expect(result.hits.filter((hit) => hit._tag === "Person")).toHaveLength(
        5,
      );
      expect(
        result.hits.filter((hit) => hit._tag === "Workspace"),
      ).toHaveLength(5);
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an environment hit never says which machine listens or whose local environment it is, and nothing is logged",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const result = yield* found(staging.slug);

        expect(result.hits).toHaveLength(1);
        const text = JSON.stringify(result);
        expect(text).not.toContain("Mara-Laptop");
        expect(text).not.toContain("user_mara");
        expect(text).not.toContain("localTo");
        expect(text).not.toContain("machine");
        expect((yield* (yield* OperatorLog).list({ limit: 10 })).items).toEqual(
          [],
        );
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("Following links", () => {
  it.effect(
    "a workspace's members carry whether they are disabled and when they were last active",
    () =>
      Effect.gen(function* () {
        yield* directory;
        yield* signInSystem.session({
          id: "s1",
          userId: "user_tomas",
          at: start,
          updatedAt: start + 4 * hour,
        });
        yield* TestClock.setTime(start + 6 * hour);
        yield* (yield* People).disable(operator, {
          userId: UserId.make("user_mara"),
          reason: Reason.make("abuse report 3"),
        });

        const acme = yield* (yield* TenantDirectory).getWorkspace(
          operator,
          WorkspaceId.make("org_acme"),
        );

        expect(
          acme.members.map((member) => [
            member.email,
            member.disabledAt && DateTime.toEpochMillis(member.disabledAt),
            member.lastActiveAt && DateTime.toEpochMillis(member.lastActiveAt),
          ]),
        ).toEqual([
          ["mara@example.test", start + 6 * hour, null],
          ["tomas@globex.test", null, start + 4 * hour],
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "each of a person's workspaces carries its environments, as an operator may see them",
    () =>
      Effect.gen(function* () {
        yield* directory;

        const tomas = yield* (yield* People).get(
          operator,
          UserId.make("user_tomas"),
        );

        expect(
          tomas.workspaces.map((workspace) => [
            workspace.name,
            workspace.environments,
          ]),
        ).toEqual([
          ["Acme", [entryOf(production), entryOf(staging)]],
          ["Globex", [entryOf(globexMain)]],
        ]);
        expect(JSON.stringify(tomas)).not.toContain("Mara-Laptop");
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a person in more workspaces than one statement may name still has every one's environments",
    () =>
      Effect.gen(function* () {
        const count = 230;
        yield* signInSystem.user({
          id: "user_busy",
          email: "busy@example.test",
          at: start,
        });
        const environments = yield* EnvironmentRepository;
        for (let n = 0; n < count; n++) {
          const id = `org_${String(n).padStart(3, "0")}`;
          yield* signInSystem.organization({ id, name: id, at: start + n });
          yield* signInSystem.member({
            organizationId: id,
            userId: "user_busy",
            role: "owner",
            at: start + n,
          });
          yield* environments.add(environment(1000 + n, id));
        }

        const busy = yield* (yield* People).get(
          operator,
          UserId.make("user_busy"),
        );

        expect(busy.workspaces).toHaveLength(count);
        expect(
          busy.workspaces.every(
            (workspace) =>
              workspace.environments.length === 1 &&
              workspace.environments[0]?.workspaceId === workspace.workspaceId,
          ),
        ).toBe(true);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});
