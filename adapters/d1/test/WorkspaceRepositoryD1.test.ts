/**
 * Creating a workspace through the sign-in system, with a stand-in for its
 * organizations: the slug it is given, and what is made of its answer.
 * The reads are `WorkspaceMembership`'s, tested against SQL beside it.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { WorkspaceRepository } from "@durablehooks/tenancy/application/WorkspaceRepository";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Layer, Ref } from "effect";
import { SecureRandom } from "effect/crypto";
import * as WorkspaceRepositoryD1 from "../src/WorkspaceRepositoryD1.ts";
import { TestDatabase } from "./support.ts";

const mara = UserId.make("user_mara");
const acme = DisplayName.make("Acme");

type Asked = Parameters<WorkspaceRepositoryD1.Organizations["create"]>[0];

const repository = (
  answer: (
    asked: Asked,
  ) => Effect.Effect<
    { readonly id: string; readonly name: string } | null,
    unknown
  >,
) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make<ReadonlyArray<Asked>>([]);
    const workspaces = yield* Effect.gen(function* () {
      return yield* WorkspaceRepository;
    }).pipe(
      Effect.provide(
        WorkspaceRepositoryD1.layer({
          create: (input) =>
            Ref.update(asked, (all) => [...all, input]).pipe(
              Effect.andThen(answer(input)),
            ),
        }).pipe(Layer.provide([TestDatabase, SecureRandom.layerWebCrypto])),
      ),
    );
    return { workspaces, asked };
  });

describe("WorkspaceRepositoryD1.create", () => {
  it.effect(
    "creates an organization owned by the person, with a slug of its own",
    () =>
      Effect.gen(function* () {
        const { workspaces, asked } = yield* repository((input) =>
          Effect.succeed({ id: "org_1", name: input.name }),
        );

        const first = yield* workspaces.create({ name: acme, owner: mara });
        yield* workspaces.create({ name: acme, owner: mara });

        expect(first).toEqual(
          new Workspace({ id: WorkspaceId.make("org_1"), name: "Acme" }),
        );
        const [one, two] = yield* Ref.get(asked);
        expect(one).toMatchObject({ name: "Acme", userId: mara });
        // `ws-` and a ULID in lower case: unique, and a valid slug.
        expect(one?.slug).toMatch(/^ws-[0-9a-hjkmnp-tv-z]{26}$/);
        expect(two?.slug).not.toBe(one?.slug);
      }),
  );

  it.effect("fails as a PersistenceError when no organization comes back", () =>
    Effect.gen(function* () {
      const { workspaces } = yield* repository(() => Effect.succeed(null));

      const error = yield* Effect.flip(
        workspaces.create({ name: acme, owner: mara }),
      );

      expect(error._tag).toBe("PersistenceError");
      expect(error.cause).toBe("no organization was returned");
    }),
  );

  it.effect("keeps what the sign-in system failed with as the cause", () =>
    Effect.gen(function* () {
      const refused = new Error("database is locked");
      const { workspaces } = yield* repository(() => Effect.fail(refused));

      const error = yield* Effect.flip(
        workspaces.create({ name: acme, owner: mara }),
      );

      expect(error._tag).toBe("PersistenceError");
      expect(error.operation).toBe("WorkspaceRepository.create");
      expect(error.cause).toBe(refused);
    }),
  );
});
