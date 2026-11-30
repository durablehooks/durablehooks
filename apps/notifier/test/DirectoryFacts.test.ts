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
  SignedUp,
  WorkspaceCreated,
} from "@durablehooks/notices/domain/Notice";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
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

/** The directory's environments, and its workspace, which may not answer. */
const directory = (workspace: "there" | "gone" | "broken" = "there") =>
  Layer.mergeAll(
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
        listByWorkspace: () => Effect.die("not asked"),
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
            ? Effect.fail(
                new PersistenceError({
                  operation: "WorkspaceDirectoryRepository.find",
                  cause: "down",
                }),
              )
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

/** The lookups over a directory where `usr_1` belongs to these, oldest first. */
const factsFor = (
  theirs: ReadonlyArray<string>,
  notice: Parameters<NoticeFacts["Service"]["factsFor"]>[0],
  workspace: "there" | "gone" | "broken" = "there",
) =>
  Effect.gen(function* () {
    return yield* (yield* NoticeFacts).factsFor(notice);
  }).pipe(
    Effect.provide(
      DirectoryFacts.layer.pipe(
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
            }),
          ),
        ),
        Layer.provide(directory(workspace)),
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
});
