/**
 * The control plane's view of the directory, across every tenant: the
 * workspaces, one workspace's members and environments, one environment's
 * record and API keys; revoking any key; and suspending, resuming and
 * deleting an environment.
 *
 * Suspending and resuming write the environment's store first and the
 * directory's copy after (`EnvironmentStore`). Both writes are harmless to
 * repeat, so if the second fails the action fails, the operator runs it
 * again, and the two agree. Deleting goes the other way, so that nothing
 * can address the environment before its data is destroyed: the keys and
 * the record first, then the store, each step again harmless to repeat. A
 * delete that stopped after the record went is finished by deleting again,
 * which is why a delete for a record that is not there purges the store
 * and succeeds.
 *
 * It also answers what the control plane's Overview and its usage screens
 * need of the directory: how large it is (`sizes`), and the names of the
 * workspaces and environments the usage ledger names (`lookUp`), which may
 * be gone from the directory since. Both count or find; neither lists.
 * Like every read here, neither is logged.
 *
 * Only the directory is read here. What an environment received and
 * delivered lives in its own object, which the admin Worker asks; this
 * context never sees a webhook. Of a key, an operator sees what its owners
 * see in a list: never the secret, which is not stored, nor its hash. Of
 * an environment's record, everything but the machine it was last listened
 * to from and whose local environment it is (`EnvironmentEntry`).
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { ApiKey, ApiKeyId } from "../domain/ApiKey.ts";
import { Environment } from "../domain/Environment.ts";
import { EnvironmentSlug } from "../domain/EnvironmentSlug.ts";
import { maxMembers } from "../domain/Member.ts";
import type { Operator } from "../domain/Operator.ts";
import { ActionName, type Reason } from "../domain/OperatorAction.ts";
import { UserId } from "../domain/UserId.ts";
import { DisplayName, WorkspaceId } from "../domain/Workspace.ts";
import { WorkspaceSummary } from "../domain/WorkspaceSummary.ts";
import { ApiKeyNotFound } from "./ApiKeys.ts";
import { ApiKeyRepository } from "./ApiKeyRepository.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { EnvironmentStore } from "./EnvironmentStore.ts";
import { maxPageSize, OperatorLog } from "./OperatorLog.ts";
import { WorkspaceDirectoryRepository } from "./WorkspaceDirectoryRepository.ts";

export const WorkspacePage = Schema.Struct({
  items: Schema.Array(WorkspaceSummary),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(WorkspaceId),
});
export type WorkspacePage = typeof WorkspacePage.Type;

/** A member of a workspace, as an operator sees them. */
export class WorkspaceMemberEntry extends Schema.Class<WorkspaceMemberEntry>(
  "@durablehooks/tenancy/WorkspaceMemberEntry",
)({
  userId: UserId,
  email: Schema.String,
  role: Schema.String,
}) {}

/**
 * An environment's record as an operator sees it: the directory's
 * `Environment` without the machine it was last listened to from, and
 * without whose local environment it is (`localTo`). An operator may learn
 * whether a machine is listening, from the object's presence, but not
 * which, nor whose (docs/definition.md). Whether an environment is a
 * member's own to develop against tells an operator nothing they need to
 * suspend, resume or delete it, and with whose it is it would say which
 * person works on what: so it is left out, and a local environment reads
 * as any other, by the name it was given (`local`). Copied field by field
 * (`entryOf`), so a field added to `Environment` does not reach an
 * operator unless it is added here.
 */
export class EnvironmentEntry extends Schema.Class<EnvironmentEntry>(
  "@durablehooks/tenancy/EnvironmentEntry",
)({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtc,
  /** The directory's copy of when it was suspended; `null` when it is not. */
  suspendedAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** What of an environment's record an operator is shown. */
export const entryOf = (environment: Environment): EnvironmentEntry =>
  new EnvironmentEntry({
    id: environment.id,
    workspaceId: environment.workspaceId,
    slug: environment.slug,
    name: environment.name,
    createdAt: environment.createdAt,
    suspendedAt: environment.suspendedAt,
  });

export class WorkspaceDetail extends Schema.Class<WorkspaceDetail>(
  "@durablehooks/tenancy/WorkspaceDetail",
)({
  workspace: WorkspaceSummary,
  /** In the order they joined. */
  members: Schema.Array(WorkspaceMemberEntry),
  /** Oldest first. */
  environments: Schema.Array(EnvironmentEntry),
}) {}

/** An environment's record in the directory, with its owner and its keys. */
export class EnvironmentRecord extends Schema.Class<EnvironmentRecord>(
  "@durablehooks/tenancy/EnvironmentRecord",
)({
  environment: EnvironmentEntry,
  /** `null` only if the workspace is gone and the environment is not. */
  workspace: Schema.NullOr(WorkspaceSummary),
  /** Newest first, revoked ones included. */
  keys: Schema.Array(ApiKey),
}) {}

/**
 * How large the directory is: every workspace and environment, how many
 * workspaces were made since a time, and how many environments the
 * directory's copy says are suspended.
 */
export class DirectorySizes extends Schema.Class<DirectorySizes>(
  "@durablehooks/tenancy/DirectorySizes",
)({
  workspaces: Schema.Int,
  /** Made at or after the time asked about. */
  workspacesCreated: Schema.Int,
  environments: Schema.Int,
  suspendedEnvironments: Schema.Int,
}) {}

/**
 * The workspaces and environments among those asked about that the
 * directory still has, in no order. One it no longer has is left out.
 */
export class DirectoryLookup extends Schema.Class<DirectoryLookup>(
  "@durablehooks/tenancy/DirectoryLookup",
)({
  workspaces: Schema.Array(WorkspaceSummary),
  environments: Schema.Array(EnvironmentEntry),
}) {}

export class WorkspaceNotFound extends Schema.TaggedError<WorkspaceNotFound>()(
  "WorkspaceNotFound",
  { workspaceId: WorkspaceId },
) {}

export class EnvironmentNotFound extends Schema.TaggedError<EnvironmentNotFound>()(
  "EnvironmentNotFound",
  { environmentId: EnvironmentId },
) {}

/**
 * The slug given to confirm a delete is not the environment's: a guard
 * against deleting the wrong one. Nothing was done.
 */
export class EnvironmentSlugMismatch extends Schema.TaggedError<EnvironmentSlugMismatch>()(
  "EnvironmentSlugMismatch",
  {
    environmentId: EnvironmentId,
    /** What was given; absent when none was. */
    given: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

export const revokeKey = ActionName.make("api-key.revoke");
export const suspendEnvironment = ActionName.make("environment.suspend");
export const resumeEnvironment = ActionName.make("environment.resume");
export const deleteEnvironment = ActionName.make("environment.delete");

export class TenantDirectory extends Context.Service<
  TenantDirectory,
  {
    /** Workspaces newest first, optionally only those whose name has `name`. */
    readonly listWorkspaces: (
      operator: Operator,
      query: {
        readonly limit: number;
        readonly before?: WorkspaceId | undefined;
        readonly name?: string | undefined;
      },
    ) => Effect.Effect<WorkspacePage, PersistenceError>;

    readonly getWorkspace: (
      operator: Operator,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<WorkspaceDetail, WorkspaceNotFound | PersistenceError>;

    readonly getEnvironment: (
      operator: Operator,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      EnvironmentRecord,
      EnvironmentNotFound | PersistenceError
    >;

    /**
     * How large the directory is, with the workspaces made at or after
     * `since`. Counted, never listed.
     */
    readonly sizes: (
      operator: Operator,
      query: { readonly since: DateTime.Utc },
    ) => Effect.Effect<DirectorySizes, PersistenceError>;

    /**
     * The workspaces and environments among these that the directory still
     * has: what names the ones the usage ledger speaks of.
     */
    readonly lookUp: (
      operator: Operator,
      query: {
        readonly workspaceIds: ReadonlyArray<WorkspaceId>;
        readonly environmentIds: ReadonlyArray<EnvironmentId>;
      },
    ) => Effect.Effect<DirectoryLookup, PersistenceError>;

    /**
     * Revokes any key, at once and for good. Revoking twice is not an
     * error, and keeps the first time.
     */
    readonly revokeKey: (
      operator: Operator,
      input: { readonly keyId: ApiKeyId; readonly reason: Reason },
    ) => Effect.Effect<ApiKey, ApiKeyNotFound | PersistenceError>;

    /**
     * Suspends an environment: it accepts no webhook and sends nothing
     * until resumed, and its tenants can still read it. Suspending one
     * already suspended keeps the time it was first suspended.
     */
    readonly suspendEnvironment: (
      operator: Operator,
      input: { readonly environmentId: EnvironmentId; readonly reason: Reason },
    ) => Effect.Effect<
      EnvironmentRecord,
      EnvironmentNotFound | PersistenceError
    >;

    /** Resumes an environment. Resuming one not suspended is harmless. */
    readonly resumeEnvironment: (
      operator: Operator,
      input: { readonly environmentId: EnvironmentId; readonly reason: Reason },
    ) => Effect.Effect<
      EnvironmentRecord,
      EnvironmentNotFound | PersistenceError
    >;

    /**
     * Deletes an environment and its webhook data, for good. While its
     * record exists, `slug` must be its slug. Without a record there is no
     * slug to check: the store is purged again, which is harmless, so a
     * delete that stopped part-way is finished.
     */
    readonly deleteEnvironment: (
      operator: Operator,
      input: {
        readonly environmentId: EnvironmentId;
        readonly slug?: EnvironmentSlug | undefined;
        readonly reason: Reason;
      },
    ) => Effect.Effect<void, EnvironmentSlugMismatch | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/TenantDirectory") {
  static readonly layer = Layer.effect(
    TenantDirectory,
    Effect.gen(function* () {
      const workspaces = yield* WorkspaceDirectoryRepository;
      const environments = yield* EnvironmentRepository;
      const keys = yield* ApiKeyRepository;
      const store = yield* EnvironmentStore;
      const log = yield* OperatorLog;

      const forOperator = (operator: Operator) =>
        Effect.annotateCurrentSpan(
          "durablehooks.operator.user",
          operator.userId,
        );

      const listWorkspaces = Effect.fn("TenantDirectory.listWorkspaces")(
        function* (
          operator: Operator,
          query: {
            readonly limit: number;
            readonly before?: WorkspaceId | undefined;
            readonly name?: string | undefined;
          },
        ) {
          yield* forOperator(operator);
          const limit = Math.min(Math.max(1, query.limit), maxPageSize);
          const fragment = query.name?.trim();
          // One more than asked for says whether another page exists.
          const rows = yield* workspaces.list({
            limit: limit + 1,
            before: query.before,
            nameContains: fragment === "" ? undefined : fragment,
          });
          const items = rows.slice(0, limit);
          const last = items.at(-1);
          return { items, next: rows.length > limit && last ? last.id : null };
        },
      );

      const getWorkspace = Effect.fn("TenantDirectory.getWorkspace")(function* (
        operator: Operator,
        workspaceId: WorkspaceId,
      ) {
        yield* forOperator(operator);
        const workspace = yield* workspaces.find(workspaceId);
        if (Option.isNone(workspace)) {
          return yield* new WorkspaceNotFound({ workspaceId });
        }
        const members = yield* workspaces.membersOf(workspaceId, maxMembers);
        return new WorkspaceDetail({
          workspace: workspace.value,
          members: members.map(
            (member) =>
              new WorkspaceMemberEntry({
                userId: member.userId,
                email: member.email,
                role: member.role,
              }),
          ),
          environments: (yield* environments.listByWorkspace(workspaceId)).map(
            entryOf,
          ),
        });
      });

      /** The environment's record, or `EnvironmentNotFound`. */
      const findEnvironment = Effect.fnUntraced(function* (
        environmentId: EnvironmentId,
      ) {
        const environment = yield* environments.findById(environmentId);
        if (Option.isNone(environment)) {
          return yield* new EnvironmentNotFound({ environmentId });
        }
        return environment.value;
      });

      const recordOf = Effect.fnUntraced(function* (environment: Environment) {
        const workspace = yield* workspaces.find(environment.workspaceId);
        return new EnvironmentRecord({
          environment: entryOf(environment),
          workspace: Option.getOrNull(workspace),
          keys: yield* keys.listByEnvironment(environment.id),
        });
      });

      const getEnvironment = Effect.fn("TenantDirectory.getEnvironment")(
        function* (operator: Operator, environmentId: EnvironmentId) {
          yield* forOperator(operator);
          return yield* recordOf(yield* findEnvironment(environmentId));
        },
      );

      const sizes = Effect.fn("TenantDirectory.sizes")(function* (
        operator: Operator,
        query: { readonly since: DateTime.Utc },
      ) {
        yield* forOperator(operator);
        const workspaceCount = yield* workspaces.count({
          createdSince: query.since,
        });
        const environmentCount = yield* environments.count();
        return new DirectorySizes({
          workspaces: workspaceCount.total,
          workspacesCreated: workspaceCount.created,
          environments: environmentCount.total,
          suspendedEnvironments: environmentCount.suspended,
        });
      });

      const lookUp = Effect.fn("TenantDirectory.lookUp")(function* (
        operator: Operator,
        query: {
          readonly workspaceIds: ReadonlyArray<WorkspaceId>;
          readonly environmentIds: ReadonlyArray<EnvironmentId>;
        },
      ) {
        yield* forOperator(operator);
        // Nothing asked, nothing read.
        const found = {
          workspaces:
            query.workspaceIds.length === 0
              ? []
              : yield* workspaces.findMany([...new Set(query.workspaceIds)]),
          environments:
            query.environmentIds.length === 0
              ? []
              : yield* environments.findMany([
                  ...new Set(query.environmentIds),
                ]),
        };
        return new DirectoryLookup({
          workspaces: found.workspaces,
          environments: found.environments.map(entryOf),
        });
      });

      const environmentTarget = (environment: {
        readonly id: EnvironmentId;
        readonly slug?: EnvironmentSlug | undefined;
      }) => ({
        kind: "environment",
        id: environment.id,
        ...(environment.slug === undefined ? {} : { label: environment.slug }),
      });

      const suspend = Effect.fn("TenantDirectory.suspendEnvironment")(
        function* (
          operator: Operator,
          input: {
            readonly environmentId: EnvironmentId;
            readonly reason: Reason;
          },
        ) {
          yield* forOperator(operator);
          const environment = yield* findEnvironment(input.environmentId);
          return yield* log.record(
            {
              operator,
              action: suspendEnvironment,
              target: environmentTarget(environment),
              reason: input.reason,
            },
            Effect.gen(function* () {
              // The store first: it is what enforces it. The directory's
              // copy follows; if writing it fails, so does the action,
              // and running it again makes the two agree.
              const since = yield* store.suspend(environment.id);
              yield* environments.setSuspendedAt(environment.id, since);
              return yield* recordOf(
                new Environment({ ...environment, suspendedAt: since }),
              );
            }),
          );
        },
      );

      const resume = Effect.fn("TenantDirectory.resumeEnvironment")(function* (
        operator: Operator,
        input: {
          readonly environmentId: EnvironmentId;
          readonly reason: Reason;
        },
      ) {
        yield* forOperator(operator);
        const environment = yield* findEnvironment(input.environmentId);
        return yield* log.record(
          {
            operator,
            action: resumeEnvironment,
            target: environmentTarget(environment),
            reason: input.reason,
          },
          Effect.gen(function* () {
            // In the same order as suspending, for the same reason.
            yield* store.resume(environment.id);
            yield* environments.setSuspendedAt(environment.id, null);
            return yield* recordOf(
              new Environment({ ...environment, suspendedAt: null }),
            );
          }),
        );
      });

      const remove = Effect.fn("TenantDirectory.deleteEnvironment")(function* (
        operator: Operator,
        input: {
          readonly environmentId: EnvironmentId;
          readonly slug?: EnvironmentSlug | undefined;
          readonly reason: Reason;
        },
      ) {
        yield* forOperator(operator);
        const found = yield* environments.findById(input.environmentId);
        if (Option.isSome(found) && input.slug !== found.value.slug) {
          return yield* new EnvironmentSlugMismatch({
            environmentId: input.environmentId,
            given: input.slug ?? null,
            message:
              input.slug === undefined
                ? "Give the environment's slug to delete it."
                : "That is not this environment's slug.",
          });
        }
        yield* log.record(
          {
            operator,
            action: deleteEnvironment,
            // The log is all that will name it once this is done.
            target: environmentTarget({
              id: input.environmentId,
              slug: Option.match(found, {
                onNone: () => input.slug,
                onSome: (environment) => environment.slug,
              }),
            }),
            reason: input.reason,
          },
          Effect.gen(function* () {
            // Nothing can address it once these are gone: the API refuses
            // it, its keys stop working, and ingest cannot find its slug.
            // The record goes last, since a retry checks the slug on it.
            yield* keys.removeByEnvironment(input.environmentId);
            yield* environments.remove(input.environmentId);
            // Then its data. An isolate of ingest may still remember the
            // slug and call the object, which from now on refuses.
            yield* store.purge(input.environmentId);
          }),
        );
      });

      const revoke = Effect.fn("TenantDirectory.revokeKey")(function* (
        operator: Operator,
        input: { readonly keyId: ApiKeyId; readonly reason: Reason },
      ) {
        return yield* log.record(
          {
            operator,
            action: revokeKey,
            target: { kind: "api-key", id: input.keyId },
            reason: input.reason,
          },
          Effect.gen(function* () {
            // One statement: revoking twice keeps the first time, and a
            // use recorded meanwhile cannot bring the key back.
            const revoked = yield* keys.revoke(
              input.keyId,
              yield* DateTime.now,
            );
            if (Option.isNone(revoked)) {
              return yield* new ApiKeyNotFound({ id: input.keyId });
            }
            return revoked.value;
          }),
        );
      });

      return TenantDirectory.of({
        listWorkspaces,
        getWorkspace,
        getEnvironment,
        sizes,
        lookUp,
        revokeKey: revoke,
        suspendEnvironment: suspend,
        resumeEnvironment: resume,
        deleteEnvironment: remove,
      });
    }),
  );
}
