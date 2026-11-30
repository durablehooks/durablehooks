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
 * - Anything else: nothing.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { NoticeFacts } from "@durablehooks/notices/application/NoticeFacts";
import { EnvironmentFacts, Facts } from "@durablehooks/notices/domain/Facts";
import type { Notice } from "@durablehooks/notices/domain/Notice";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { WorkspaceDirectoryRepository } from "@durablehooks/tenancy/application/WorkspaceDirectoryRepository";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Effect, Layer, Option } from "effect";

export const layer = Layer.effect(
  NoticeFacts,
  Effect.gen(function* () {
    const workspaces = yield* WorkspaceRepository;
    const environments = yield* EnvironmentRepository;
    const directory = yield* WorkspaceDirectoryRepository;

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
        case "SignedUp":
          return Facts.none;
      }
    });

    return NoticeFacts.of({ factsFor });
  }),
);
