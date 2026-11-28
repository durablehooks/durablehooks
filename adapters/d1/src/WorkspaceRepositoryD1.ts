/**
 * `WorkspaceRepository` on the sign-in system: a workspace is a Better Auth
 * organization. Its reads go straight to the sign-in system's tables in the
 * control database (`WorkspaceMembership.ts`); creating one is the sign-in
 * system's own to do, so the Worker that hosts it hands this its way of
 * creating an organization.
 *
 * That is taken as a function rather than as Better Auth itself, so this
 * adapter knows the control database and nothing of the sign-in library,
 * and its rules (the slug, a missing answer) are tested without one.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import * as WorkspaceMembership from "./WorkspaceMembership.ts";

/** What creating a workspace needs of the sign-in system. */
export interface Organizations {
  /** Creates an organization with `userId` as its owner. */
  readonly create: (input: {
    readonly name: string;
    readonly slug: string;
    readonly userId: string;
  }) => Effect.Effect<
    { readonly id: string; readonly name: string } | null,
    unknown
  >;
}

/**
 * Better Auth wants every organization to have a unique slug. Nothing here
 * uses it, so it is made from a ULID, which no two workspaces share.
 */
export const slugPrefix = "ws-";

export const layer = (organizations: Organizations) =>
  Layer.effect(
    WorkspaceRepository,
    Effect.gen(function* () {
      const reads = yield* WorkspaceMembership.make;
      const random = yield* SecureRandom.SecureRandom;

      return WorkspaceRepository.of({
        ...reads,
        create: Effect.fn("WorkspaceRepository.create")(function* ({
          name,
          owner,
        }) {
          const slug = `${slugPrefix}${(yield* random.ulid).toLowerCase()}`;
          const created = yield* organizations.create({
            name,
            slug,
            userId: owner,
          });
          if (created === null) {
            return yield* Effect.fail("no organization was returned");
          }
          return new Workspace({
            id: WorkspaceId.make(created.id),
            name: created.name,
          });
        }, failAs("WorkspaceRepository.create")),
      });
    }),
  );
