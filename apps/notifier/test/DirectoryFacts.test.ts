/**
 * The notifier's lookups on the directory: a new workspace is its
 * creator's first when it is the oldest they belong to; a sign-up needs
 * nothing looked up.
 */
import { describe, expect } from "bun:test";
import { NoticeFacts } from "@durablehooks/notices/application/NoticeFacts";
import { Facts } from "@durablehooks/notices/domain/Facts";
import {
  SignedUp,
  WorkspaceCreated,
} from "@durablehooks/notices/domain/Notice";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer } from "effect";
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

/** The lookups over a directory where `usr_1` belongs to these, oldest first. */
const factsFor = (
  theirs: ReadonlyArray<string>,
  notice: Parameters<NoticeFacts["Service"]["factsFor"]>[0],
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
});
