/**
 * What this package's tests run on: the tenancy use cases, on the real
 * repositories, on a fresh in-memory SQLite database with the committed
 * migrations applied. Only workspaces are a stand-in, because they belong to
 * the sign-in system: here they are a list in memory.
 */
import { Access } from "@durablehooks/tenancy/application/Access";
import { ApiKeys } from "@durablehooks/tenancy/application/ApiKeys";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import { OperatorLogRepository } from "@durablehooks/tenancy/application/OperatorLogRepository";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun";
import { migrate } from "drizzle-orm/effect-sqlite-bun/migrator";
import { DateTime, Effect, Layer, Ref } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import * as ApiKeyRepositoryD1 from "../src/ApiKeyRepositoryD1.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as EnvironmentRepositoryD1 from "../src/EnvironmentRepositoryD1.ts";
import * as OperatorLogRepositoryD1 from "../src/OperatorLogRepositoryD1.ts";
import { relations } from "../src/schema.ts";

const migrationsFolder = new URL("../migrations", import.meta.url).pathname;

const TestDatabase = Layer.effect(
  ControlDatabase,
  Effect.gen(function* () {
    const db = yield* BunDrizzle.makeWithDefaults({ relations });
    yield* migrate(db, { migrationsFolder }).pipe(Effect.orDie);
    return db;
  }),
).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:" })));

const WorkspacesInMemory = Layer.effect(
  WorkspaceRepository,
  Effect.gen(function* () {
    const all = yield* Ref.make<
      ReadonlyArray<{ readonly workspace: Workspace; readonly owner: UserId }>
    >([]);
    return WorkspaceRepository.of({
      create: ({ name, owner }) =>
        Ref.modify(all, (existing) => {
          const workspace = new Workspace({
            id: WorkspaceId.make(`ws_${existing.length + 1}`),
            name,
          });
          return [workspace, [...existing, { workspace, owner }]];
        }),
      listFor: (userId) =>
        Effect.map(Ref.get(all), (existing) =>
          existing
            .filter((entry) => entry.owner === userId)
            .map((entry) => entry.workspace),
        ),
      membersOf: (workspaceId, limit) =>
        Effect.map(Ref.get(all), (existing) =>
          existing
            .filter((entry) => entry.workspace.id === workspaceId)
            .slice(0, limit)
            .map(
              (entry) =>
                new Member({
                  userId: entry.owner,
                  name: entry.owner,
                  email: `${entry.owner}@example.test`,
                  role: "owner",
                  joinedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
                }),
            ),
        ),
      isMember: (userId, workspaceId) =>
        Effect.map(Ref.get(all), (existing) =>
          existing.some(
            (entry) =>
              entry.owner === userId && entry.workspace.id === workspaceId,
          ),
        ),
    });
  }),
);

export const TestLayer = Layer.mergeAll(
  Workspaces.layer,
  Environments.layer,
  ApiKeys.layer,
).pipe(
  Layer.provideMerge(Access.layer),
  Layer.provide(
    Layer.mergeAll(
      EnvironmentRepositoryD1.layer,
      ApiKeyRepositoryD1.layer,
      WorkspacesInMemory,
    ),
  ),
  Layer.provideMerge(TestDatabase),
  Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
);

/**
 * The operator log on the real repository, on its own database. `repository`
 * may change what the real one does, to make a write fail.
 */
export const operatorLogLayer = (
  repository: (
    real: OperatorLogRepository["Service"],
  ) => OperatorLogRepository["Service"] = (real) => real,
) =>
  OperatorLog.layer.pipe(
    Layer.provide(
      Layer.effect(
        OperatorLogRepository,
        Effect.gen(function* () {
          return repository(yield* OperatorLogRepository);
        }),
      ).pipe(Layer.provide(OperatorLogRepositoryD1.layer)),
    ),
    Layer.provideMerge(TestDatabase),
    Layer.provide(SecureRandom.layerWebCrypto),
  );

export const mara = new SignedInUser({ userId: UserId.make("user_mara") });
export const tomas = new SignedInUser({ userId: UserId.make("user_tomas") });
