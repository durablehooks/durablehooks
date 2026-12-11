/**
 * How large a workspace is, as the API Worker counts it against a plan:
 * its environments without its members' local ones, its members with its
 * pending invitations (not those past their time, answered or revoked, nor
 * one to the address a new invitation would replace), and the workspaces a
 * person owns, whatever else their roles say.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect, Layer } from "effect";
import * as EnvironmentRepositoryD1 from "../src/EnvironmentRepositoryD1.ts";
import * as WorkspaceSizesD1 from "../src/WorkspaceSizesD1.ts";
import { signInSystem, TestDatabaseWithSignIn } from "./support.ts";

const start = Date.UTC(2026, 11, 11, 12, 0, 0);
const now = DateTime.makeUnsafe(start);
const day = 86_400_000;

const layer = Layer.mergeAll(
  WorkspaceSizesD1.layer,
  EnvironmentRepositoryD1.layer,
).pipe(Layer.provideMerge(TestDatabaseWithSignIn));

/** Two people and Acme, owned by Mara, with Tomas a member. */
const people = Effect.gen(function* () {
  yield* signInSystem.user({
    id: "user_mara",
    email: "mara@example.test",
    at: start,
  });
  yield* signInSystem.user({
    id: "user_tomas",
    email: "tomas@example.test",
    at: start,
  });
  for (const [id, name] of [
    ["org_acme", "Acme"],
    ["org_globex", "Globex"],
    ["org_initech", "Initech"],
    ["org_hooli", "Hooli"],
  ] as const) {
    yield* signInSystem.organization({ id, name, at: start });
  }
  yield* signInSystem.member({
    organizationId: "org_acme",
    userId: "user_mara",
    role: "owner",
    at: start,
  });
  yield* signInSystem.member({
    organizationId: "org_acme",
    userId: "user_tomas",
    role: "member",
    at: start,
  });
  yield* signInSystem.member({
    organizationId: "org_globex",
    userId: "user_mara",
    role: "admin",
    at: start,
  });
  yield* signInSystem.member({
    organizationId: "org_initech",
    userId: "user_mara",
    role: "admin,owner",
    at: start,
  });
  yield* signInSystem.member({
    organizationId: "org_hooli",
    userId: "user_tomas",
    role: "owner",
    at: start,
  });
});

let made = 0;
const environment = (workspaceId: string, localTo: string | null) =>
  Effect.gen(function* () {
    made += 1;
    const n = String(made).padStart(4, "0");
    yield* (yield* EnvironmentRepository).add(
      new Environment({
        id: EnvironmentId.make(`env_01JDK3V8Q2Z5X7W9B4N6M0${n}`),
        workspaceId: WorkspaceId.make(workspaceId),
        slug: EnvironmentSlug.make(`zz${n}abcdefgh`.slice(0, 12)),
        name: DisplayName.make(localTo === null ? "production" : "local"),
        createdAt: now,
        suspendedAt: null,
        machine: null,
        localTo: localTo === null ? null : UserId.make(localTo),
      }),
    );
  });

describe("WorkspaceSizes", () => {
  it.effect(
    "a workspace's environments, its members' local ones not counted",
    () =>
      Effect.gen(function* () {
        yield* environment("org_acme", null);
        yield* environment("org_acme", null);
        yield* environment("org_acme", "user_mara");
        yield* environment("org_globex", null);
        const sizes = yield* WorkspaceSizes;

        expect(
          yield* sizes.sharedEnvironments(WorkspaceId.make("org_acme")),
        ).toBe(2);
        expect(
          yield* sizes.sharedEnvironments(WorkspaceId.make("org_none")),
        ).toBe(0);
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "members, and invitations still pending, but one to the address being invited again",
    () =>
      Effect.gen(function* () {
        yield* people;
        const invited = (
          id: string,
          email: string,
          status: string,
          expiresAt: number,
        ) =>
          signInSystem.invitation({
            id,
            organizationId: "org_acme",
            email,
            role: "member",
            inviterId: "user_mara",
            at: start,
            expiresAt,
            status,
          });
        yield* invited("inv_1", "Nia@example.test", "pending", start + day);
        yield* invited("inv_2", "ken@example.test", "pending", start + day);
        yield* invited("inv_3", "old@example.test", "pending", start - 1);
        yield* invited("inv_4", "gone@example.test", "canceled", start + day);
        yield* invited("inv_5", "in@example.test", "accepted", start + day);
        const sizes = yield* WorkspaceSizes;
        const acme = WorkspaceId.make("org_acme");

        expect(yield* sizes.seats(acme, now)).toEqual({
          members: 2,
          pending: 2,
        });
        expect(yield* sizes.seats(acme, now, "nia@example.test")).toEqual({
          members: 2,
          pending: 1,
        });
        expect(yield* sizes.seats(WorkspaceId.make("org_hooli"), now)).toEqual({
          members: 1,
          pending: 0,
        });
      }).pipe(Effect.provide(layer)),
  );

  it.effect("the workspaces a person owns, whatever else their roles say", () =>
    Effect.gen(function* () {
      yield* people;
      const sizes = yield* WorkspaceSizes;

      const owned = (userId: string) =>
        Effect.map(sizes.ownedBy(UserId.make(userId)), (ids) =>
          ids.map(String).sort(),
        );

      expect(yield* owned("user_mara")).toEqual(["org_acme", "org_initech"]);
      expect(yield* owned("user_tomas")).toEqual(["org_hooli"]);
      expect(yield* owned("user_nobody")).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});
