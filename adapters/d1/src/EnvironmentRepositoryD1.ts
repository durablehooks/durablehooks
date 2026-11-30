/**
 * `EnvironmentRepository` on the control database. A row's machine is two
 * nullable columns, read back as one `LinkedMachine` or `null`, and written
 * together in one `UPDATE`.
 *
 * A member's local environment is made with one `INSERT` that does nothing
 * when the member already has one in the workspace (the unique index on
 * workspace and `local_to`): D1 has no transactions, so a read and then a
 * write could make two, and the index is what makes it one.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  LinkedMachine,
  MachineLabel,
} from "@durablehooks/tenancy/domain/LinkedMachine";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundValues from "./BoundValues.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import { environments } from "./schema.ts";

/** Oldest first, as one statement's `ORDER BY id` would have them. */
const oldestFirst = (found: ReadonlyArray<Environment>) =>
  [...found].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const Row = Schema.Struct({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtcFromMillis,
  suspendedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  machineName: Schema.NullOr(MachineLabel),
  machineConnectedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  localTo: Schema.NullOr(UserId),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toEnvironments = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map(
      ({ machineName, machineConnectedAt, ...row }) =>
        new Environment({
          ...row,
          // Both are written together, so either both are there or neither.
          machine:
            machineName === null || machineConnectedAt === null
              ? null
              : new LinkedMachine({
                  name: machineName,
                  connectedAt: machineConnectedAt,
                }),
        }),
    ),
  );

export const layer = Layer.effect(
  EnvironmentRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const rowOf = (environment: Environment) => ({
      id: environment.id,
      workspaceId: environment.workspaceId,
      slug: environment.slug,
      name: environment.name,
      createdAt: DateTime.toEpochMillis(environment.createdAt),
      suspendedAt:
        environment.suspendedAt === null
          ? null
          : DateTime.toEpochMillis(environment.suspendedAt),
      machineName: environment.machine?.name ?? null,
      machineConnectedAt:
        environment.machine === null
          ? null
          : DateTime.toEpochMillis(environment.machine.connectedAt),
      localTo: environment.localTo,
    });

    const add = Effect.fn("EnvironmentRepository.add")(function* (
      environment: Environment,
    ) {
      yield* db.insert(environments).values(rowOf(environment));
    }, failAs("EnvironmentRepository.add"));

    const addLocal = Effect.fn("EnvironmentRepository.addLocal")(function* (
      environment: Environment,
    ) {
      yield* db
        .insert(environments)
        .values(rowOf(environment))
        .onConflictDoNothing({
          target: [environments.workspaceId, environments.localTo],
        });
    }, failAs("EnvironmentRepository.addLocal"));

    const findLocal = Effect.fn("EnvironmentRepository.findLocal")(function* (
      workspaceId: WorkspaceId,
      userId: UserId,
    ) {
      const rows = yield* db
        .select()
        .from(environments)
        .where(
          and(
            eq(environments.workspaceId, workspaceId),
            eq(environments.localTo, userId),
          ),
        )
        .limit(1);
      return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
    }, failAs("EnvironmentRepository.findLocal"));

    const findById = Effect.fn("EnvironmentRepository.findById")(function* (
      id: EnvironmentId,
    ) {
      const rows = yield* db
        .select()
        .from(environments)
        .where(eq(environments.id, id))
        .limit(1);
      return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
    }, failAs("EnvironmentRepository.findById"));

    const findBySlug = Effect.fn("EnvironmentRepository.findBySlug")(function* (
      slug: EnvironmentSlug,
    ) {
      const rows = yield* db
        .select()
        .from(environments)
        .where(eq(environments.slug, slug))
        .limit(1);
      return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
    }, failAs("EnvironmentRepository.findBySlug"));

    const listByWorkspace = Effect.fn("EnvironmentRepository.listByWorkspace")(
      function* (workspaceId: WorkspaceId) {
        const rows = yield* db
          .select()
          .from(environments)
          .where(eq(environments.workspaceId, workspaceId))
          .orderBy(asc(environments.id));
        return yield* toEnvironments(rows);
      },
      failAs("EnvironmentRepository.listByWorkspace"),
    );

    const listByWorkspaces = Effect.fn(
      "EnvironmentRepository.listByWorkspaces",
    )(function* (workspaceIds: ReadonlyArray<WorkspaceId>) {
      const found = yield* BoundValues.readAll(
        [...new Set(workspaceIds)],
        (chunk) =>
          Effect.gen(function* () {
            return yield* toEnvironments(
              yield* db
                .select()
                .from(environments)
                .where(inArray(environments.workspaceId, [...chunk])),
            );
          }),
      );
      return oldestFirst(found);
    }, failAs("EnvironmentRepository.listByWorkspaces"));

    const findByIds = Effect.fn("EnvironmentRepository.findByIds")(function* (
      ids: ReadonlyArray<EnvironmentId>,
    ) {
      const found = yield* BoundValues.readAll([...new Set(ids)], (chunk) =>
        Effect.gen(function* () {
          return yield* toEnvironments(
            yield* db
              .select()
              .from(environments)
              .where(inArray(environments.id, [...chunk])),
          );
        }),
      );
      return oldestFirst(found);
    }, failAs("EnvironmentRepository.findByIds"));

    const setSuspendedAt = Effect.fn("EnvironmentRepository.setSuspendedAt")(
      function* (id: EnvironmentId, at: DateTime.Utc | null) {
        yield* db
          .update(environments)
          .set({
            suspendedAt: at === null ? null : DateTime.toEpochMillis(at),
          })
          .where(eq(environments.id, id));
      },
      failAs("EnvironmentRepository.setSuspendedAt"),
    );

    const setMachine = Effect.fn("EnvironmentRepository.setMachine")(function* (
      id: EnvironmentId,
      machine: LinkedMachine,
    ) {
      yield* db
        .update(environments)
        .set({
          machineName: machine.name,
          machineConnectedAt: DateTime.toEpochMillis(machine.connectedAt),
        })
        .where(eq(environments.id, id));
    }, failAs("EnvironmentRepository.setMachine"));

    const remove = Effect.fn("EnvironmentRepository.remove")(function* (
      id: EnvironmentId,
    ) {
      yield* db.delete(environments).where(eq(environments.id, id));
    }, failAs("EnvironmentRepository.remove"));

    return EnvironmentRepository.of({
      add,
      addLocal,
      findLocal,
      findById,
      findBySlug,
      listByWorkspace,
      listByWorkspaces,
      findByIds,
      setSuspendedAt,
      setMachine,
      remove,
    });
  }),
);
