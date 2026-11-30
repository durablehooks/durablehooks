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
 * - Anything else: nothing.
 */
import { NoticeFacts } from "@durablehooks/notices/application/NoticeFacts";
import { Facts } from "@durablehooks/notices/domain/Facts";
import type { Notice } from "@durablehooks/notices/domain/Notice";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Effect, Layer } from "effect";

export const layer = Layer.effect(
  NoticeFacts,
  Effect.gen(function* () {
    const workspaces = yield* WorkspaceRepository;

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
        case "SignedUp":
          return Facts.none;
      }
    });

    return NoticeFacts.of({ factsFor });
  }),
);
