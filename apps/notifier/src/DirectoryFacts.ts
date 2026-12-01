/**
 * The notifier's lookups (`NoticeFacts`), on the directory: tenancy's
 * ports on the control database. This is where the notices context, which
 * may not import tenancy, is joined to it, as `EnvironmentLive.ts` joins
 * routing to delivery.
 *
 * - A new workspace: whether it is the oldest of its creator's workspaces
 *   (`WorkspaceRepository.listFor`, oldest first). Asked here, off the
 *   creator's request, rather than by the API Worker while it answers.
 *   It is read when the notice is posted, seconds later, and stays true of
 *   that workspace whatever the creator does next.
 * - An environment's milestone (`FirstRequest`, `FirstDelivery`,
 *   `MachineLinked`): the environment as the directory has it
 *   (`EnvironmentRepository.findById`: its name, slug, whether it is a
 *   member's local environment, when it was made) and its workspace's name
 *   (`WorkspaceDirectoryRepository.find`). Its object, which sends two of
 *   them, knows only its identifier. An environment the directory does not
 *   have (deleted since, or a stack with sign-in off, where nothing is in
 *   the directory) is looked up as nothing, and worded by its identifier.
 *   A workspace that cannot be read leaves only its name out.
 * - What an operator did (`OperatorActed`): the thing it was done to, as
 *   the directory has it now. An environment as for a milestone; a
 *   person's address (`PeopleRepository.find`); an API key's environment
 *   (`ApiKeyRepository.findById`); a workspace's name. A thing the
 *   directory no longer has (an environment just deleted) is worded by
 *   what the log named it. And the link to its history in the control
 *   plane's Log, when this Worker was told where that is (`ControlPlane.ts`).
 *   Each lookup that fails is logged and left out, so the link stays.
 * - A sign-in to the control plane (`OperatorSignedIn`): the link to that
 *   address's sign-ins in the Log.
 * - An operator's action left unfinished (a `Finding` of the scheduled
 *   checks): the link to that operator's actions of that kind in the Log.
 *   The checks' other findings, and the digest, carry the names they need:
 *   the notifier looked them up when it made them.
 * - Anything else: nothing.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { NoticeFacts } from "@durablehooks/notices/application/NoticeFacts";
import { EnvironmentFacts, Facts } from "@durablehooks/notices/domain/Facts";
import type { ActionTarget, Notice } from "@durablehooks/notices/domain/Notice";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Layer, Option, Schema } from "effect";
import * as ControlPlane from "./ControlPlane.ts";

const isEnvironmentId = Schema.is(EnvironmentId);
const isApiKeyId = Schema.is(ApiKeyId);
const isUserId = Schema.is(UserId);
const isWorkspaceId = Schema.is(WorkspaceId);

/** A lookup that fails is logged, and what it would have found left out. */
const orNothing = (what: string) =>
  Effect.catchCause((cause) =>
    Effect.logWarning(
      `${what} could not be looked up; it is left out`,
      cause,
    ).pipe(Effect.as({})),
  );

/**
 * The lookups, with the control plane's origin when the stack gave this
 * Worker one (`ControlPlane.adminOrigin`).
 */
export const layer = (controlPlane: Option.Option<string>) =>
  Layer.effect(
    NoticeFacts,
    Effect.gen(function* () {
      const workspaces = yield* WorkspaceRepository;
      const environments = yield* EnvironmentRepository;
      const directory = yield* WorkspaceDirectoryRepository;
      const people = yield* PeopleRepository;
      const keys = yield* ApiKeyRepository;

      const environmentFacts = Effect.fnUntraced(function* (id: EnvironmentId) {
        const found = yield* environments.findById(id);
        if (Option.isNone(found)) {
          return Facts.none;
        }
        const environment = found.value;
        const workspace = yield* directory
          .find(environment.workspaceId)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "an environment's workspace could not be looked up; its name is left out",
                cause,
              ).pipe(Effect.as(Option.none())),
            ),
          );
        return new Facts({
          environment: new EnvironmentFacts({
            name: environment.name,
            slug: environment.slug,
            workspaceId: environment.workspaceId,
            ...Option.match(workspace, {
              onNone: () => ({}),
              onSome: ({ name }) => ({ workspaceName: name }),
            }),
            local: environment.localTo !== null,
            createdAt: environment.createdAt,
          }),
        });
      });

      /** What an operator's target is now, as far as the directory says. */
      const targetFacts = (
        target: ActionTarget,
      ): Effect.Effect<
        {
          readonly environment?: EnvironmentFacts;
          readonly personEmail?: string;
          readonly workspaceName?: string;
        },
        PersistenceError
      > => {
        const { kind, id } = target;
        if (kind === "environment" && isEnvironmentId(id)) {
          return environmentFacts(id).pipe(
            Effect.map(({ environment }) =>
              environment === undefined ? {} : { environment },
            ),
          );
        }
        if (kind === "api-key" && isApiKeyId(id)) {
          return keys.findById(id).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed({}),
                onSome: (key) =>
                  environmentFacts(key.environmentId).pipe(
                    Effect.map(({ environment }) =>
                      environment === undefined ? {} : { environment },
                    ),
                  ),
              }),
            ),
          );
        }
        if (kind === "user" && isUserId(id)) {
          return people.find(id).pipe(
            Effect.map(
              Option.match({
                onNone: () => ({}),
                onSome: (person) => ({ personEmail: person.email }),
              }),
            ),
          );
        }
        if (kind === "workspace" && isWorkspaceId(id)) {
          return directory.find(id).pipe(
            Effect.map(
              Option.match({
                onNone: () => ({}),
                onSome: (workspace) => ({ workspaceName: workspace.name }),
              }),
            ),
          );
        }
        return Effect.succeed({});
      };

      /** The link to the Log, narrowed to what a notice is about. */
      const logUrl = (
        link: (origin: string) => string,
      ): { readonly logUrl?: string } =>
        Option.match(controlPlane, {
          onNone: () => ({}),
          onSome: (origin) => ({ logUrl: link(origin) }),
        });

      const factsFor = Effect.fn("NoticeFacts.factsFor")(function* (
        notice: Notice,
      ) {
        switch (notice._tag) {
          case "WorkspaceCreated": {
            const theirs = yield* workspaces.listFor(
              UserId.make(notice.creatorId),
            );
            return new Facts({
              firstWorkspace: theirs[0]?.id === notice.workspaceId,
            });
          }
          case "FirstRequest":
          case "FirstDelivery":
          case "MachineLinked":
            return yield* environmentFacts(notice.environmentId);
          case "OperatorActed": {
            const { target } = notice;
            if (target === null) {
              return new Facts(
                logUrl((origin) =>
                  ControlPlane.operatorUrl(
                    origin,
                    notice.operatorEmail,
                    notice.action,
                  ),
                ),
              );
            }
            const found = yield* targetFacts(target).pipe(
              orNothing(`what an operator's ${target.kind} is`),
            );
            return new Facts({
              ...found,
              ...logUrl((origin) => ControlPlane.historyUrl(origin, target)),
            });
          }
          case "OperatorSignedIn":
            return new Facts(
              logUrl((origin) =>
                ControlPlane.operatorUrl(
                  origin,
                  notice.email,
                  // The action the log recorded this way of signing in as.
                  notice.way === "passkey"
                    ? "operator.passkey-sign-in"
                    : "operator.sign-in",
                ),
              ),
            );
          case "Finding": {
            // An operator's action left unfinished links to their actions
            // of that kind in the Log; the other findings name what they
            // are about themselves.
            const { found } = notice;
            return found._tag === "OperatorActionStuck"
              ? new Facts(
                  logUrl((origin) =>
                    ControlPlane.operatorUrl(
                      origin,
                      found.operatorEmail,
                      found.action,
                    ),
                  ),
                )
              : Facts.none;
          }
          case "SignedUp":
          case "Recovered":
          case "Digest":
          case "ErrorsSeen":
          case "NewErrors":
          case "ErrorsRolledUp":
          case "DeployStarted":
          case "DeployEnded":
            return Facts.none;
        }
      });

      return NoticeFacts.of({ factsFor });
    }),
  );
