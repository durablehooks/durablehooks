/**
 * `EnvironmentRepository` on the control database. A row's machine is two
 * nullable columns, read back as one `LinkedMachine` or `null`, and written
 * together in one `UPDATE`. The first machine is written by an `UPDATE`
 * that touches only a row with none, and returns the row it wrote, so
 * whether it was the first is the statement's own answer.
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
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { member, organization } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import { environments } from "./schema.ts";

/** Long-lived ingress aliases and sockets must still name a live directory row. */
export const exists = Effect.fn("EnvironmentRepository.exists")(function* (
  db: ControlDatabase["Service"],
  id: EnvironmentId,
) {
  const rows = yield* db
    .select({ id: environments.id })
    .from(environments)
    .where(eq(environments.id, id))
    .limit(1);
  return rows.length === 1;
}, failAs("EnvironmentRepository.exists"));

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

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(EnvironmentId));

const decodeCount = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ total: Schema.Int, suspended: Schema.Int })),
);

const toEnvironment = ({
  machineName,
  machineConnectedAt,
  ...row
}: typeof Row.Type) =>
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
  });

const toEnvironments = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) => decoded.map(toEnvironment));

const decodePlaces = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: WorkspaceId,
      name: Schema.String,
      environment: Schema.NullOr(Row),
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

    const memberships = (userId: UserId) =>
      db
        .select({ id: member.organizationId })
        .from(member)
        .where(eq(member.userId, userId));

    const findForMember = Effect.fn("EnvironmentRepository.findForMember")(
      function* (id: EnvironmentId, userId: UserId) {
        const rows = yield* db
          .select()
          .from(environments)
          .where(
            and(
              eq(environments.id, id),
              inArray(environments.workspaceId, memberships(userId)),
            ),
          )
          .limit(1);
        return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
      },
      failAs("EnvironmentRepository.findForMember"),
    );

    const placesFor = Effect.fn("EnvironmentRepository.placesFor")(function* (
      userId: UserId,
    ) {
      // Keep empty workspaces and read membership in the same snapshot as their contents.
      const rows = yield* db
        .select({
          id: organization.id,
          name: organization.name,
          environment: environments,
        })
        .from(organization)
        .leftJoin(environments, eq(environments.workspaceId, organization.id))
        .where(inArray(organization.id, memberships(userId)))
        .orderBy(
          asc(organization.createdAt),
          asc(organization.id),
          asc(environments.id),
        );
      const places = new Map<
        WorkspaceId,
        { workspace: Workspace; environments: Environment[] }
      >();
      for (const { id, name, environment } of yield* decodePlaces(rows)) {
        let place = places.get(id);
        if (!place) {
          place = { workspace: new Workspace({ id, name }), environments: [] };
          places.set(id, place);
        }
        if (environment !== null)
          place.environments.push(toEnvironment(environment));
      }
      return [...places.values()];
    }, failAs("EnvironmentRepository.placesFor"));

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
      if (workspaceIds.length === 0) {
        return [];
      }
      // One JSON text value, as `findMany` sends its list: a person's
      // workspaces are as many as they are, and D1 binds at most 100.
      const rows = yield* db
        .select()
        .from(environments)
        .where(
          sql`${environments.workspaceId} IN (SELECT value FROM json_each(${JSON.stringify(workspaceIds)}))`,
        )
        .orderBy(asc(environments.id));
      return yield* toEnvironments(rows);
    }, failAs("EnvironmentRepository.listByWorkspaces"));

    const findMany = Effect.fn("EnvironmentRepository.findMany")(function* (
      ids: ReadonlyArray<EnvironmentId>,
    ) {
      if (ids.length === 0) {
        return [];
      }
      // One JSON text value, read with `json_each`, as `OwnersD1.ts` sends
      // its lists: D1 binds at most 100 values to a statement.
      const rows = yield* db
        .select()
        .from(environments)
        .where(
          sql`${environments.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
        )
        .orderBy(asc(environments.id));
      return yield* toEnvironments(rows);
    }, failAs("EnvironmentRepository.findMany"));

    const count = Effect.fn("EnvironmentRepository.count")(function* () {
      const rows = yield* decodeCount(
        yield* db.all(
          sql`SELECT count(*) AS "total", count(${environments.suspendedAt}) AS "suspended" FROM ${environments}`,
        ),
      );
      return rows[0] ?? { total: 0, suspended: 0 };
    }, failAs("EnvironmentRepository.count"));

    const listIds = Effect.fn("EnvironmentRepository.listIds")(
      function* (query: {
        readonly after?: EnvironmentId | undefined;
        readonly limit: number;
      }) {
        // On the primary key, so a page is a seek, however many there are.
        const rows = yield* db
          .select({ id: environments.id })
          .from(environments)
          .where(
            query.after === undefined
              ? undefined
              : gt(environments.id, query.after),
          )
          .orderBy(asc(environments.id))
          .limit(query.limit);
        return yield* decodeIds(rows.map((row) => row.id));
      },
      failAs("EnvironmentRepository.listIds"),
    );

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

    const setFirstMachine = Effect.fn("EnvironmentRepository.setFirstMachine")(
      function* (id: EnvironmentId, machine: LinkedMachine) {
        const written = yield* db
          .update(environments)
          .set({
            machineName: machine.name,
            machineConnectedAt: DateTime.toEpochMillis(machine.connectedAt),
          })
          .where(and(eq(environments.id, id), isNull(environments.machineName)))
          .returning({ id: environments.id });
        return written.length > 0;
      },
      failAs("EnvironmentRepository.setFirstMachine"),
    );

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
      findForMember,
      placesFor,
      findBySlug,
      listByWorkspace,
      listByWorkspaces,
      findMany,
      count,
      listIds,
      setSuspendedAt,
      setMachine,
      setFirstMachine,
      remove,
    });
  }),
);
