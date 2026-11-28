/**
 * The control plane's view of the directory, across every tenant: the
 * workspaces, one workspace's members and environments, one environment's
 * record and API keys; and revoking any key.
 *
 * Only the directory is read here. What an environment received and
 * delivered lives in its own object, which the admin Worker asks; this
 * context never sees a webhook. Of a key, an operator sees what its owners
 * see in a list: never the secret, which is not stored, nor its hash.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { ApiKey, ApiKeyId } from "../domain/ApiKey.ts";
import { Environment } from "../domain/Environment.ts";
import { maxMembers } from "../domain/Member.ts";
import type { Operator } from "../domain/Operator.ts";
import { ActionName, type Reason } from "../domain/OperatorAction.ts";
import { UserId } from "../domain/UserId.ts";
import { WorkspaceId } from "../domain/Workspace.ts";
import { WorkspaceSummary } from "../domain/WorkspaceSummary.ts";
import { ApiKeyNotFound } from "./ApiKeys.ts";
import { ApiKeyRepository } from "./ApiKeyRepository.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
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

export class WorkspaceDetail extends Schema.Class<WorkspaceDetail>(
  "@durablehooks/tenancy/WorkspaceDetail",
)({
  workspace: WorkspaceSummary,
  /** In the order they joined. */
  members: Schema.Array(WorkspaceMemberEntry),
  /** Oldest first. */
  environments: Schema.Array(Environment),
}) {}

/** An environment's record in the directory, with its owner and its keys. */
export class EnvironmentRecord extends Schema.Class<EnvironmentRecord>(
  "@durablehooks/tenancy/EnvironmentRecord",
)({
  environment: Environment,
  /** `null` only if the workspace is gone and the environment is not. */
  workspace: Schema.NullOr(WorkspaceSummary),
  /** Newest first, revoked ones included. */
  keys: Schema.Array(ApiKey),
}) {}

export class WorkspaceNotFound extends Schema.TaggedError<WorkspaceNotFound>()(
  "WorkspaceNotFound",
  { workspaceId: WorkspaceId },
) {}

export class EnvironmentNotFound extends Schema.TaggedError<EnvironmentNotFound>()(
  "EnvironmentNotFound",
  { environmentId: EnvironmentId },
) {}

export const revokeKey = ActionName.make("api-key.revoke");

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

    /** Revokes any key, at once and for good. Revoking twice is not an error. */
    readonly revokeKey: (
      operator: Operator,
      input: { readonly keyId: ApiKeyId; readonly reason: Reason },
    ) => Effect.Effect<ApiKey, ApiKeyNotFound | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/TenantDirectory") {
  static readonly layer = Layer.effect(
    TenantDirectory,
    Effect.gen(function* () {
      const workspaces = yield* WorkspaceDirectoryRepository;
      const environments = yield* EnvironmentRepository;
      const keys = yield* ApiKeyRepository;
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
          environments: yield* environments.listByWorkspace(workspaceId),
        });
      });

      const getEnvironment = Effect.fn("TenantDirectory.getEnvironment")(
        function* (operator: Operator, environmentId: EnvironmentId) {
          yield* forOperator(operator);
          const environment = yield* environments.findById(environmentId);
          if (Option.isNone(environment)) {
            return yield* new EnvironmentNotFound({ environmentId });
          }
          const workspace = yield* workspaces.find(
            environment.value.workspaceId,
          );
          return new EnvironmentRecord({
            environment: environment.value,
            workspace: Option.getOrNull(workspace),
            keys: yield* keys.listByEnvironment(environmentId),
          });
        },
      );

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
            const found = yield* keys.findById(input.keyId);
            if (Option.isNone(found)) {
              return yield* new ApiKeyNotFound({ id: input.keyId });
            }
            const revoked = found.value.revoked(yield* DateTime.now);
            yield* keys.save(revoked);
            return revoked;
          }),
        );
      });

      return TenantDirectory.of({
        listWorkspaces,
        getWorkspace,
        getEnvironment,
        revokeKey: revoke,
      });
    }),
  );
}
