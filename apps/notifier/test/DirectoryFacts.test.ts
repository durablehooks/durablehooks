/**
 * The notifier's lookups on the directory: a new workspace is its
 * creator's first when it is the oldest they belong to; an environment's
 * milestone is given the environment as the directory has it, and its
 * workspace's name; an environment the directory does not have, nothing;
 * a sign-up needs nothing looked up.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { NoticeFacts } from "@durablehooks/notices/application/NoticeFacts";
import { EnvironmentFacts, Facts } from "@durablehooks/notices/domain/Facts";
import {
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  OperatorActed,
  OperatorSignedIn,
  SignedUp,
  WorkspaceCreated,
} from "@durablehooks/notices/domain/Notice";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Person } from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer, Option } from "effect";
import * as DirectoryFacts from "../src/DirectoryFacts.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z");

const created = (workspaceId: string) =>
  new WorkspaceCreated({
    workspaceId,
    name: "Acme",
    slug: "ws-1",
    creatorId: "usr_1",
    creatorEmail: "ada@example.com",
    at,
  });

const made = DateTime.makeUnsafe("2026-11-30T09:00:00Z");

const production = new Environment({
  id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  workspaceId: WorkspaceId.make("org_1"),
  slug: EnvironmentSlug.make("k3v8q2p4m7x9"),
  name: DisplayName.make("production"),
  createdAt: made,
  suspendedAt: null,
  machine: null,
  localTo: null,
});

const local = new Environment({
  ...production,
  id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
  name: DisplayName.make("local"),
  localTo: UserId.make("usr_1"),
});

const gone = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TE");

const key = new ApiKey({
  id: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  environmentId: production.id,
  name: DisplayName.make("deploys"),
  hint: "dh_abcdef",
  createdAt: made,
  lastUsedAt: null,
  revokedAt: made,
});

const grace = new Person({
  id: UserId.make("usr_2"),
  name: "Grace Hopper",
  email: "grace@example.com",
  createdAt: made,
  workspaceCount: 1,
  disabledAt: made,
  lastActiveAt: null,
});

const down = (operation: string) =>
  Effect.fail(new PersistenceError({ operation, cause: "down" }));

/**
 * The directory's environments, people and keys, and its workspace, which
 * may not answer; people may not either.
 */
const directory = (
  workspace: "there" | "gone" | "broken" = "there",
  peopleAnswer = true,
) =>
  Layer.mergeAll(
    Layer.succeed(
      PeopleRepository,
      PeopleRepository.of({
        find: (id) =>
          peopleAnswer
            ? Effect.succeed(
                Option.fromNullishOr(id === grace.id ? grace : undefined),
              )
            : down("PeopleRepository.find"),
        list: () => Effect.die("not asked"),
        count: () => Effect.die("not asked"),
        signUpsByDomain: () => Effect.die("not asked"),
        findByEmails: () => Effect.die("not asked"),
        workspacesOf: () => Effect.die("not asked"),
        sessionsOf: () => Effect.die("not asked"),
        endSessions: () => Effect.die("not asked"),
        disable: () => Effect.die("not asked"),
        enable: () => Effect.die("not asked"),
        isDisabled: () => Effect.die("not asked"),
      }),
    ),
    Layer.succeed(
      ApiKeyRepository,
      ApiKeyRepository.of({
        findById: (id) =>
          Effect.succeed(Option.fromNullishOr(id === key.id ? key : undefined)),
        add: () => Effect.die("not asked"),
        findBySecretHash: () => Effect.die("not asked"),
        findByHint: () => Effect.die("not asked"),
        listByEnvironment: () => Effect.die("not asked"),
        recordUse: () => Effect.die("not asked"),
        revoke: () => Effect.die("not asked"),
        removeByEnvironment: () => Effect.die("not asked"),
      }),
    ),
    Layer.succeed(
      EnvironmentRepository,
      EnvironmentRepository.of({
        findById: (id) =>
          Effect.succeed(
            Option.fromNullishOr(
              [production, local].find((environment) => environment.id === id),
            ),
          ),
        add: () => Effect.die("not asked"),
        findBySlug: () => Effect.die("not asked"),
        addLocal: () => Effect.die("not asked"),
        findLocal: () => Effect.die("not asked"),
        findMany: () => Effect.die("not asked"),
        count: () => Effect.die("not asked"),
        listIds: () => Effect.die("not asked"),
        listByWorkspace: () => Effect.die("not asked"),
        findForMember: () => Effect.die("not asked"),
        placesFor: () => Effect.die("not asked"),
        listByWorkspaces: () => Effect.die("not asked"),
        setSuspendedAt: () => Effect.die("not asked"),
        setMachine: () => Effect.die("not asked"),
        setFirstMachine: () => Effect.die("not asked"),
        remove: () => Effect.die("not asked"),
      }),
    ),
    Layer.succeed(
      WorkspaceDirectoryRepository,
      WorkspaceDirectoryRepository.of({
        find: (id) =>
          workspace === "broken"
            ? down("WorkspaceDirectoryRepository.find")
            : Effect.succeed(
                workspace === "gone"
                  ? Option.none()
                  : Option.some(
                      new WorkspaceSummary({
                        id,
                        name: "Analytical Engines",
                        createdAt: made,
                        memberCount: 1,
                        environmentCount: 2,
                      }),
                    ),
              ),
        list: () => Effect.die("not asked"),
        findMany: () => Effect.die("not asked"),
        count: () => Effect.die("not asked"),
        membersOf: () => Effect.die("not asked"),
      }),
    ),
  );

/**
 * The lookups over a directory where `usr_1` belongs to these, oldest
 * first, in a notifier that knows where the control plane is if told.
 */
const factsFor = (
  theirs: ReadonlyArray<string>,
  notice: Parameters<NoticeFacts["Service"]["factsFor"]>[0],
  workspace: "there" | "gone" | "broken" = "there",
  options: {
    readonly controlPlane?: string;
    readonly peopleAnswer?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    return yield* (yield* NoticeFacts).factsFor(notice);
  }).pipe(
    Effect.provide(
      DirectoryFacts.layer(Option.fromNullishOr(options.controlPlane)).pipe(
        Layer.provide(
          Layer.succeed(
            WorkspaceRepository,
            WorkspaceRepository.of({
              listFor: () =>
                Effect.succeed(
                  theirs.map(
                    (id) =>
                      new Workspace({ id: WorkspaceId.make(id), name: id }),
                  ),
                ),
              create: () => Effect.die("not asked"),
              membersOf: () => Effect.die("not asked"),
              isMember: () => Effect.die("not asked"),
              roleOf: () => Effect.die("not asked"),
            }),
          ),
        ),
        Layer.provide(directory(workspace, options.peopleAnswer)),
      ),
    ),
  );

describe("DirectoryFacts", () => {
  it.effect("a workspace is its creator's first when it is their oldest", () =>
    Effect.gen(function* () {
      expect(yield* factsFor(["org_1", "org_2"], created("org_1"))).toEqual(
        new Facts({ firstWorkspace: true }),
      );
      expect(yield* factsFor(["org_1", "org_2"], created("org_2"))).toEqual(
        new Facts({ firstWorkspace: false }),
      );
    }),
  );

  it.effect("a sign-up looks nothing up", () =>
    Effect.gen(function* () {
      const signedUp = new SignedUp({
        userId: "usr_1",
        email: "ada@example.com",
        name: null,
        admission: null,
        at,
      });
      expect(yield* factsFor([], signedUp)).toEqual(Facts.none);
    }),
  );

  it.effect(
    "an environment's milestone is given the environment and its workspace's name",
    () =>
      Effect.gen(function* () {
        const facts = new Facts({
          environment: new EnvironmentFacts({
            name: "production",
            slug: "k3v8q2p4m7x9",
            workspaceId: "org_1",
            workspaceName: "Analytical Engines",
            local: false,
            createdAt: made,
          }),
        });
        for (const notice of [
          new FirstRequest({ environmentId: production.id, source: null, at }),
          new FirstDelivery({
            environmentId: production.id,
            via: "dispatch",
            at,
          }),
          new MachineLinked({ environmentId: production.id, at }),
        ]) {
          expect(yield* factsFor([], notice)).toEqual(facts);
        }
      }),
  );

  it.effect("a member's local environment is said to be one", () =>
    Effect.gen(function* () {
      const facts = yield* factsFor(
        [],
        new MachineLinked({ environmentId: local.id, at }),
      );
      expect(facts.environment?.local).toBe(true);
    }),
  );

  it.effect("an environment the directory does not have is given nothing", () =>
    Effect.gen(function* () {
      expect(
        yield* factsFor([], new MachineLinked({ environmentId: gone, at })),
      ).toEqual(Facts.none);
    }),
  );

  it.effect(
    "a workspace that is gone or cannot be read leaves only its name out",
    () =>
      Effect.gen(function* () {
        const notice = new MachineLinked({ environmentId: production.id, at });
        for (const workspace of ["gone", "broken"] as const) {
          const facts = yield* factsFor([], notice, workspace);
          expect(facts.environment?.name).toBe("production");
          expect(facts.environment?.workspaceName).toBeUndefined();
        }
      }),
  );

  describe("what an operator did", () => {
    const controlPlane = "https://admin.example.com";
    const acted = (target: OperatorActed["target"]) =>
      new OperatorActed({
        entryId: "opa_1",
        operatorEmail: "operator@example.com",
        action: "environment.suspend",
        target,
        reason: null,
        outcome: "succeeded",
        recorded: true,
        at,
      });
    const productionFacts = new EnvironmentFacts({
      name: "production",
      slug: "k3v8q2p4m7x9",
      workspaceId: "org_1",
      workspaceName: "Analytical Engines",
      local: false,
      createdAt: made,
    });

    it.effect(
      "is given the environment it was done to, and a link to its history",
      () =>
        Effect.gen(function* () {
          expect(
            yield* factsFor(
              [],
              acted({ kind: "environment", id: production.id }),
              "there",
              { controlPlane },
            ),
          ).toEqual(
            new Facts({
              environment: productionFacts,
              logUrl: `${controlPlane}/log?targetKind=environment&targetId=${production.id}`,
            }),
          );
        }),
    );

    it.effect(
      "is given a person's address, an API key's environment, a workspace's name",
      () =>
        Effect.gen(function* () {
          expect(
            yield* factsFor([], acted({ kind: "user", id: grace.id })),
          ).toEqual(new Facts({ personEmail: "grace@example.com" }));
          expect(
            yield* factsFor([], acted({ kind: "api-key", id: key.id })),
          ).toEqual(new Facts({ environment: productionFacts }));
          expect(
            yield* factsFor([], acted({ kind: "workspace", id: "org_1" })),
          ).toEqual(new Facts({ workspaceName: "Analytical Engines" }));
          // An address is its own name; an unknown kind is looked up as
          // nothing; and a thing the directory no longer has, as nothing.
          for (const target of [
            { kind: "sign-up-address", id: "new@example.com" },
            { kind: "thing", id: "t_1" },
            { kind: "environment", id: gone, label: "old-slug" },
            { kind: "environment", id: "not-an-id" },
          ]) {
            expect(yield* factsFor([], acted(target))).toEqual(Facts.none);
          }
        }),
    );

    it.effect("keeps its link when what it was done to cannot be read", () =>
      Effect.gen(function* () {
        expect(
          yield* factsFor([], acted({ kind: "user", id: grace.id }), "there", {
            controlPlane,
            peopleAnswer: false,
          }),
        ).toEqual(
          new Facts({
            logUrl: `${controlPlane}/log?targetKind=user&targetId=usr_2`,
          }),
        );
      }),
    );

    it.effect(
      "done to nothing in particular, links to the operator's actions of its kind",
      () =>
        Effect.gen(function* () {
          expect(
            yield* factsFor([], acted(null), "there", { controlPlane }),
          ).toEqual(
            new Facts({
              logUrl: `${controlPlane}/log?operator=operator%40example.com&action=environment.suspend`,
            }),
          );
        }),
    );

    it.effect("a sign-in links to that address's sign-ins", () =>
      Effect.gen(function* () {
        const signedIn = new OperatorSignedIn({
          entryId: "opa_2",
          email: "operator@example.com",
          operatorId: null,
          way: "password",
          outcome: "failed",
          recorded: true,
          at,
        });
        expect(
          yield* factsFor([], signedIn, "there", { controlPlane }),
        ).toEqual(
          new Facts({
            logUrl: `${controlPlane}/log?operator=operator%40example.com&action=operator.sign-in`,
          }),
        );
        expect(yield* factsFor([], signedIn)).toEqual(Facts.none);
        // With a passkey: the log records it as an action of its own.
        expect(
          yield* factsFor(
            [],
            new OperatorSignedIn({ ...signedIn, way: "passkey" }),
            "there",
            { controlPlane },
          ),
        ).toEqual(
          new Facts({
            logUrl: `${controlPlane}/log?operator=operator%40example.com&action=operator.passkey-sign-in`,
          }),
        );
      }),
    );
  });
});
