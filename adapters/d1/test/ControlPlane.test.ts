/**
 * The control plane's use cases, run for real against SQLite in memory with
 * Better Auth's tables beside ours: who may sign up, people and their
 * accounts, and the directory across tenants. Every change is in the
 * operator log.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { ApiKeyNotFound } from "@durablehooks/tenancy/application/ApiKeys";
import { ApiKeyRepository } from "@durablehooks/tenancy/application/ApiKeyRepository";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import {
  OperatorAccount,
  People,
  PersonNotFound,
} from "@durablehooks/tenancy/application/People";
import { SignInPolicy } from "@durablehooks/tenancy/application/SignInPolicy";
import {
  AllowedAddressNotFound,
  SignUpAllowlist,
} from "@durablehooks/tenancy/application/SignUpAllowlist";
import {
  EnvironmentNotFound,
  EnvironmentSlugMismatch,
  TenantDirectory,
  WorkspaceNotFound,
} from "@durablehooks/tenancy/application/TenantDirectory";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { entryOf } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Clock, DateTime, Effect, Layer, Option, Redacted, Ref } from "effect";
import { TestClock } from "effect/testing";
import {
  controlPlaneLayer,
  controlPlaneLayerWith,
  openSignUpLayer,
  operator,
  signInSystem,
  TestStore,
} from "./support.ts";

const start = Date.UTC(2026, 10, 28, 12, 0, 0);
const hour = 3_600_000;
const reason = Reason.make("support ticket 7");

/** What an operators' list that cannot be read fails with. */
const unreadable = new PersistenceError({
  operation: "OperatorList.read",
  cause: new Error("the secret could not be read"),
});

/** The newest entry of the operator log. */
const lastLogged = Effect.gen(function* () {
  const log = yield* OperatorLog;
  return (yield* log.list({ limit: 1 })).items[0];
});

/** Mara, Tomas and the operator, made an hour apart, oldest first. */
const threePeople = Effect.gen(function* () {
  yield* signInSystem.user({
    id: "user_mara",
    email: "mara@example.test",
    name: "Mara",
    at: start,
  });
  yield* signInSystem.user({
    id: "user_tomas",
    email: "tomas_100%@example.test",
    name: "Tomas",
    at: start + hour,
  });
  yield* signInSystem.user({
    id: "user_operator",
    email: "operator@example.test",
    name: "Operator",
    at: start + 2 * hour,
  });
});

/** Acme, Mara's, with Tomas as a member; Globex, Tomas's own. */
const twoWorkspaces = Effect.gen(function* () {
  yield* threePeople;
  yield* signInSystem.organization({ id: "org_acme", name: "Acme", at: start });
  yield* signInSystem.organization({
    id: "org_globex",
    name: "Globex 100%",
    at: start + hour,
  });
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
    at: start + hour,
  });
  yield* signInSystem.member({
    organizationId: "org_globex",
    userId: "user_tomas",
    role: "owner",
    at: start + hour,
  });
});

const acmeProduction = new Environment({
  id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  workspaceId: WorkspaceId.make("org_acme"),
  slug: EnvironmentSlug.make("aaaaaaaaaaaa"),
  name: "production",
  createdAt: DateTime.makeUnsafe(start),
  suspendedAt: null,
  machine: null,
  localTo: null,
});

/** Acme's environment, with one key. */
const acmeEnvironment = Effect.gen(function* () {
  yield* twoWorkspaces;
  yield* (yield* EnvironmentRepository).add(acmeProduction);
  const key = ApiKey.issue({
    id: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: acmeProduction.id,
    name: "ci",
    secret: Redacted.make("dh_a-secret-nobody-sees"),
    at: DateTime.makeUnsafe(start),
  });
  yield* (yield* ApiKeyRepository).add(key, "a-hash-nobody-sees");
  return key;
});

describe("Who may sign up", () => {
  it.effect(
    "the deployment's addresses and the ones operators added are listed once each",
    () =>
      Effect.gen(function* () {
        const allowlist = yield* SignUpAllowlist;
        yield* TestClock.setTime(start);
        yield* allowlist.allow(operator, { email: "New@Example.test" });
        yield* TestClock.adjust("1 minute");
        yield* allowlist.allow(operator, { email: "listed@example.test" });

        const listed = yield* allowlist.list(operator);

        expect(
          listed.map((entry) => [entry.email, entry.configured, !!entry.added]),
        ).toEqual([
          ["listed@example.test", true, true],
          ["new@example.test", false, true],
          ["operator@example.test", true, false],
        ]);
        expect(listed[1]?.added?.by).toEqual(operator);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an address an operator adds may sign up, and once removed may not",
    () =>
      Effect.gen(function* () {
        const allowlist = yield* SignUpAllowlist;
        const policy = yield* SignInPolicy;

        const before = yield* policy.mayCreateAccount("new@example.test");
        yield* allowlist.allow(operator, {
          email: "new@example.test",
          reason,
        });
        const added = yield* policy.mayCreateAccount("NEW@example.test ");
        const logged = yield* lastLogged;
        yield* allowlist.disallow(operator, { email: "new@example.test" });
        const removed = yield* policy.mayCreateAccount("new@example.test");

        expect([before, added, removed]).toEqual([false, true, false]);
        expect(logged).toMatchObject({
          action: "sign-up.allow",
          target: { kind: "sign-up-address", id: "new@example.test" },
          reason: "support ticket 7",
          outcome: "succeeded",
        });
        expect(yield* lastLogged).toMatchObject({
          action: "sign-up.disallow",
          reason: null,
          outcome: "succeeded",
        });
        expect(yield* policy.mayCreateAccount("listed@example.test")).toBe(
          true,
        );
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an operator's address may sign up though no sign-up list names it",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;

        expect(yield* policy.mayCreateAccount(" FOUNDER@example.test")).toBe(
          true,
        );
        expect(yield* policy.mayCreateAccount("stranger@example.test")).toBe(
          false,
        );
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "says why an address may sign up, the deployment's list first, and nothing for one that may not",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;
        const allowlist = yield* SignUpAllowlist;
        yield* allowlist.allow(operator, { email: "new@example.test" });
        // On the deployment's list and added too: the list is asked first.
        yield* allowlist.allow(operator, { email: "listed@example.test" });
        // Invited to a workspace by a member, while the invitation waits.
        const now = yield* Clock.currentTimeMillis;
        yield* signInSystem.user({
          id: "usr_inviter",
          email: "inviter@example.test",
          at: now,
        });
        yield* signInSystem.organization({
          id: "org_invites",
          name: "Invites",
          at: now,
        });
        for (const [id, email, status] of [
          ["inv_1", "Teammate@example.test", "pending"],
          ["inv_2", "declined@example.test", "rejected"],
        ] as const) {
          yield* signInSystem.invitation({
            id,
            organizationId: "org_invites",
            email,
            role: "member",
            inviterId: "usr_inviter",
            at: now,
            expiresAt: now + 48 * hour,
            status,
          });
        }

        const answers = yield* Effect.forEach(
          [
            "Listed@example.test",
            "new@example.test",
            "teammate@example.test",
            "founder@example.test",
            "declined@example.test",
            "stranger@example.test",
          ],
          policy.admission,
        );

        expect(answers).toEqual([
          Option.some("listed"),
          Option.some("added"),
          Option.some("invited"),
          Option.some("operator"),
          Option.none(),
          Option.none(),
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an operators' list that cannot be read is never a yes, and the other lists still answer",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;
        const allowlist = yield* SignUpAllowlist;
        yield* allowlist.allow(operator, { email: "new@example.test" });

        const founder = yield* policy
          .mayCreateAccount("founder@example.test")
          .pipe(Effect.flip);

        expect(founder).toBe(unreadable);
        expect(yield* policy.mayCreateAccount("listed@example.test")).toBe(
          true,
        );
        expect(yield* policy.mayCreateAccount("new@example.test")).toBe(true);
      }).pipe(
        Effect.provide(
          controlPlaneLayerWith(
            Layer.succeed(
              OperatorList,
              OperatorList.of({ read: Effect.fail(unreadable) }),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "with sign-up open, an address nothing else allows may sign up, said as open, and the others keep their own reason",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;
        const allowlist = yield* SignUpAllowlist;
        yield* allowlist.allow(operator, { email: "new@example.test" });
        const now = yield* Clock.currentTimeMillis;
        yield* signInSystem.user({
          id: "usr_inviter",
          email: "inviter@example.test",
          at: now,
        });
        yield* signInSystem.organization({
          id: "org_invites",
          name: "Invites",
          at: now,
        });
        yield* signInSystem.invitation({
          id: "inv_1",
          organizationId: "org_invites",
          email: "teammate@example.test",
          role: "member",
          inviterId: "usr_inviter",
          at: now,
          expiresAt: now + 48 * hour,
          status: "pending",
        });

        const answers = yield* Effect.forEach(
          [
            "Listed@example.test",
            "new@example.test",
            "teammate@example.test",
            "founder@example.test",
            " Stranger@Example.test",
          ],
          policy.admission,
        );

        expect(answers).toEqual([
          Option.some("listed"),
          Option.some("added"),
          Option.some("invited"),
          Option.some("operator"),
          Option.some("open"),
        ]);
        expect(yield* policy.mayCreateAccount("stranger@example.test")).toBe(
          true,
        );
      }).pipe(Effect.provide(openSignUpLayer)),
  );

  it.effect(
    "with sign-up closed, as it is unless the deployment opens it, a stranger may not sign up",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;

        expect(yield* policy.admission("stranger@example.test")).toEqual(
          Option.none(),
        );
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "with sign-up open, an operators' list that cannot be read is still never a yes",
    () =>
      Effect.gen(function* () {
        const policy = yield* SignInPolicy;

        const stranger = yield* policy
          .mayCreateAccount("stranger@example.test")
          .pipe(Effect.flip);

        expect(stranger).toBe(unreadable);
        expect(yield* policy.mayCreateAccount("listed@example.test")).toBe(
          true,
        );
      }).pipe(
        Effect.provide(
          controlPlaneLayerWith(
            Layer.succeed(
              OperatorList,
              OperatorList.of({ read: Effect.fail(unreadable) }),
            ),
            Layer.empty,
            { open: true },
          ),
        ),
      ),
  );

  it.effect(
    "with sign-up open, a disabled account still may not start a session, and signing up made nobody an operator",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        const policy = yield* SignInPolicy;
        const mara = UserId.make("user_mara");
        yield* threePeople;

        expect(yield* policy.admission("mara@example.test")).toEqual(
          Option.some("open"),
        );
        yield* people.disable(operator, { userId: mara, reason });

        expect(yield* policy.mayStartSession(mara)).toBe(false);
        expect(
          (yield* people.operators(operator)).map((entry) => entry.email),
        ).not.toContain("mara@example.test");
      }).pipe(Effect.provide(openSignUpLayer)),
  );

  it.effect("allowing an address twice keeps the first addition", () =>
    Effect.gen(function* () {
      const allowlist = yield* SignUpAllowlist;
      yield* TestClock.setTime(start);
      const first = yield* allowlist.allow(operator, {
        email: "new@example.test",
      });
      yield* TestClock.adjust("1 hour");
      const second = yield* allowlist.allow(operator, {
        email: "new@example.test",
      });

      expect(second).toEqual(first);
      expect(first.added && DateTime.toEpochMillis(first.added.at)).toBe(start);
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an address no operator added cannot be removed, and the attempt is logged",
    () =>
      Effect.gen(function* () {
        const allowlist = yield* SignUpAllowlist;

        const configured = yield* allowlist
          .disallow(operator, { email: "listed@example.test" })
          .pipe(Effect.flip);
        const unknown = yield* allowlist
          .disallow(operator, { email: "nobody@example.test" })
          .pipe(Effect.flip);

        expect(configured).toBeInstanceOf(AllowedAddressNotFound);
        expect(configured.message).toContain("deployment's list");
        expect(unknown).toBeInstanceOf(AllowedAddressNotFound);
        expect(yield* lastLogged).toMatchObject({
          action: "sign-up.disallow",
          outcome: "failed",
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("People", () => {
  it.effect(
    "are listed newest first, a page at a time, with their workspaces counted",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        yield* twoWorkspaces;
        yield* signInSystem.session({
          id: "s1",
          userId: "user_mara",
          at: start,
          updatedAt: start + 5 * hour,
        });
        yield* signInSystem.session({
          id: "s2",
          userId: "user_mara",
          at: start + hour,
          updatedAt: start + 3 * hour,
        });

        const first = yield* people.list(operator, { limit: 2 });
        const second = yield* people.list(operator, {
          limit: 2,
          before: first.next ?? undefined,
        });

        expect(first.items.map((person): string => person.id)).toEqual([
          "user_operator",
          "user_tomas",
        ]);
        expect(first.next).toBe(UserId.make("user_tomas"));
        expect(second.items.map((person): string => person.id)).toEqual([
          "user_mara",
        ]);
        expect(second.next).toBeNull();
        const [mara] = second.items;
        expect(mara?.workspaceCount).toBe(1);
        expect(first.items[1]?.workspaceCount).toBe(2);
        expect(
          mara?.lastActiveAt && DateTime.toEpochMillis(mara.lastActiveAt),
        ).toBe(start + 5 * hour);
        expect(first.items[0]?.lastActiveAt).toBeNull();
        expect(mara?.disabledAt).toBeNull();
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "the operators are shown in the list's order, each with their account if they have one, and which is the one asking",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        yield* threePeople;

        const before = yield* people.operators(operator);
        // The founder signs up, with the address written as they like.
        yield* signInSystem.user({
          id: "user_founder",
          email: "Founder@Example.test",
          at: start + 3 * hour,
        });
        const after = yield* people.operators(operator);

        expect(
          before.map((entry) => [entry.email, entry.person?.id ?? null]),
        ).toEqual([
          ["operator@example.test", "user_operator"],
          ["founder@example.test", null],
        ]);
        expect(before.map((entry) => entry.you)).toEqual([true, false]);
        expect(after[1]?.person?.id).toBe(UserId.make("user_founder"));
        expect(after[1]?.you).toBe(false);
        // Reading who the operators are is not an action: nothing is logged.
        expect(yield* lastLogged).toBeUndefined();
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "with no operators' list there is nobody to show, and one that cannot be read fails",
    () =>
      Effect.gen(function* () {
        const empty = yield* Effect.gen(function* () {
          return yield* (yield* People).operators(operator);
        }).pipe(Effect.provide(controlPlaneLayerWith(OperatorList.fixed(""))));
        const failed = yield* Effect.gen(function* () {
          return yield* (yield* People).operators(operator);
        }).pipe(
          Effect.provide(
            controlPlaneLayerWith(
              Layer.succeed(
                OperatorList,
                OperatorList.of({ read: Effect.fail(unreadable) }),
              ),
            ),
          ),
          Effect.flip,
        );

        expect(empty).toEqual([]);
        expect(failed).toBe(unreadable);
      }),
  );

  it.effect(
    "are narrowed by a fragment of their address, taken literally",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        yield* threePeople;

        const byFragment = yield* people.list(operator, {
          limit: 10,
          email: "MARA@",
        });
        const byPercent = yield* people.list(operator, {
          limit: 10,
          email: "100%",
        });
        const byWildcard = yield* people.list(operator, {
          limit: 10,
          email: "%",
        });

        expect(byFragment.items.map((person): string => person.id)).toEqual([
          "user_mara",
        ]);
        expect(byPercent.items.map((person): string => person.id)).toEqual([
          "user_tomas",
        ]);
        expect(byWildcard.items.map((person): string => person.id)).toEqual([
          "user_tomas",
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "one is shown with their workspaces and sessions, never a token",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        yield* twoWorkspaces;
        yield* signInSystem.session({
          id: "s1",
          userId: "user_tomas",
          at: start,
          userAgent: "dh/1.0",
        });
        yield* signInSystem.session({
          id: "s2",
          userId: "user_tomas",
          at: start + hour,
        });

        const detail = yield* people.get(operator, UserId.make("user_tomas"));
        const missing = yield* people
          .get(operator, UserId.make("user_nobody"))
          .pipe(Effect.flip);

        expect(detail.person.email).toBe("tomas_100%@example.test");
        expect(
          detail.workspaces.map((workspace) => [
            workspace.name,
            workspace.role,
          ]),
        ).toEqual([
          ["Acme", "member"],
          ["Globex 100%", "owner"],
        ]);
        expect(detail.sessions.map((session) => session.userAgent)).toEqual([
          null,
          "dh/1.0",
        ]);
        expect(
          detail.sessions[1] &&
            DateTime.toEpochMillis(detail.sessions[1].expiresAt),
        ).toBe(start + 30 * 24 * hour);
        expect(JSON.stringify(detail)).not.toContain("token-");
        expect(missing).toBeInstanceOf(PersonNotFound);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("ending a person's sessions deletes them all, and is logged", () =>
    Effect.gen(function* () {
      const people = yield* People;
      yield* threePeople;
      for (const id of ["s1", "s2"]) {
        yield* signInSystem.session({ id, userId: "user_mara", at: start });
      }
      yield* signInSystem.session({
        id: "s3",
        userId: "user_tomas",
        at: start,
      });

      const ended = yield* people.endSessions(operator, {
        userId: UserId.make("user_mara"),
      });

      expect(ended).toEqual({ ended: 2 });
      expect(
        (yield* people.get(operator, UserId.make("user_mara"))).sessions,
      ).toEqual([]);
      expect(
        (yield* people.get(operator, UserId.make("user_tomas"))).sessions,
      ).toHaveLength(1);
      expect(yield* lastLogged).toMatchObject({
        action: "person.end-sessions",
        target: { kind: "user", id: "user_mara" },
        reason: null,
        outcome: "succeeded",
      });
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a disabled person has no sessions and may not start one, until enabled",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        const policy = yield* SignInPolicy;
        const mara = UserId.make("user_mara");
        yield* TestClock.setTime(start + 10 * hour);
        yield* threePeople;
        yield* signInSystem.session({ id: "s1", userId: mara, at: start });

        const disabled = yield* people.disable(operator, {
          userId: mara,
          reason,
        });
        const whileDisabled = yield* policy.mayStartSession(mara);
        const disabledLog = yield* lastLogged;
        const enabled = yield* people.enable(operator, {
          userId: mara,
          reason,
        });

        expect(
          disabled.disabledAt && DateTime.toEpochMillis(disabled.disabledAt),
        ).toBe(start + 10 * hour);
        expect((yield* people.get(operator, mara)).sessions).toEqual([]);
        expect(whileDisabled).toBe(false);
        expect(disabledLog).toMatchObject({
          action: "person.disable",
          target: { kind: "user", id: mara },
          reason: "support ticket 7",
          outcome: "succeeded",
        });
        expect(enabled.disabledAt).toBeNull();
        expect(yield* policy.mayStartSession(mara)).toBe(true);
        expect(yield* lastLogged).toMatchObject({ action: "person.enable" });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an operator's account cannot be disabled, and the attempt is logged",
    () =>
      Effect.gen(function* () {
        const people = yield* People;
        const policy = yield* SignInPolicy;
        yield* threePeople;
        yield* signInSystem.session({
          id: "s1",
          userId: "user_operator",
          at: start,
        });

        const refused = yield* people
          .disable(operator, { userId: operator.userId, reason })
          .pipe(Effect.flip);

        expect(refused).toBeInstanceOf(OperatorAccount);
        expect(yield* policy.mayStartSession(operator.userId)).toBe(true);
        expect(
          (yield* people.get(operator, operator.userId)).sessions,
        ).toHaveLength(1);
        expect(yield* lastLogged).toMatchObject({
          action: "person.disable",
          outcome: "failed",
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("The directory across tenants", () => {
  it.effect(
    "workspaces are listed newest first, a page at a time, with their sizes",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        yield* acmeEnvironment;

        const first = yield* directory.listWorkspaces(operator, { limit: 1 });
        const second = yield* directory.listWorkspaces(operator, {
          limit: 1,
          before: first.next ?? undefined,
        });
        const named = yield* directory.listWorkspaces(operator, {
          limit: 10,
          name: "%",
        });

        expect(first.items.map((workspace) => workspace.name)).toEqual([
          "Globex 100%",
        ]);
        expect(second.items[0]).toMatchObject({
          id: "org_acme",
          name: "Acme",
          memberCount: 2,
          environmentCount: 1,
        });
        expect(second.next).toBeNull();
        expect(named.items.map((workspace): string => workspace.id)).toEqual([
          "org_globex",
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("a workspace is shown with its members and environments", () =>
    Effect.gen(function* () {
      const directory = yield* TenantDirectory;
      yield* acmeEnvironment;

      const acme = yield* directory.getWorkspace(
        operator,
        WorkspaceId.make("org_acme"),
      );
      const missing = yield* directory
        .getWorkspace(operator, WorkspaceId.make("org_nobody"))
        .pipe(Effect.flip);

      expect(acme.members.map((member) => [member.email, member.role])).toEqual(
        [
          ["mara@example.test", "owner"],
          ["tomas_100%@example.test", "member"],
        ],
      );
      expect(acme.environments).toEqual([entryOf(acmeProduction)]);
      expect(missing).toBeInstanceOf(WorkspaceNotFound);
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an environment is shown with its owner and keys, never a secret or hash",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const key = yield* acmeEnvironment;

        const record = yield* directory.getEnvironment(
          operator,
          acmeProduction.id,
        );
        const missing = yield* directory
          .getEnvironment(
            operator,
            EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
          )
          .pipe(Effect.flip);

        expect(record.environment).toEqual(entryOf(acmeProduction));
        expect(record.workspace?.name).toBe("Acme");
        expect(record.keys).toEqual([key]);
        expect(JSON.stringify(record)).not.toContain("nobody-sees");
        expect(missing).toBeInstanceOf(EnvironmentNotFound);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "an operator is never shown which machine an environment was listened to from",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const environments = yield* EnvironmentRepository;
        yield* acmeEnvironment;
        yield* environments.setMachine(
          acmeProduction.id,
          new LinkedMachine({
            name: "Mara's MacBook",
            connectedAt: DateTime.makeUnsafe(start),
          }),
        );

        const shown = [
          yield* directory.getWorkspace(operator, WorkspaceId.make("org_acme")),
          yield* directory.getEnvironment(operator, acmeProduction.id),
          yield* directory.suspendEnvironment(operator, {
            environmentId: acmeProduction.id,
            reason,
          }),
          yield* directory.resumeEnvironment(operator, {
            environmentId: acmeProduction.id,
            reason,
          }),
        ];

        // The tenant's own record has it; nothing an operator is given does.
        expect(
          Option.getOrThrow(yield* environments.findById(acmeProduction.id))
            .machine?.name,
        ).toBe("Mara's MacBook");
        for (const answer of shown) {
          const encoded = JSON.stringify(answer);
          expect(encoded).not.toContain("MacBook");
          expect(encoded).not.toContain("machine");
        }
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("any key can be revoked, and the revocation is logged", () =>
    Effect.gen(function* () {
      const directory = yield* TenantDirectory;
      yield* TestClock.setTime(start + hour);
      const key = yield* acmeEnvironment;

      const revoked = yield* directory.revokeKey(operator, {
        keyId: key.id,
        reason,
      });
      const listed = yield* directory.getEnvironment(
        operator,
        acmeProduction.id,
      );
      const missing = yield* directory
        .revokeKey(operator, {
          keyId: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
          reason,
        })
        .pipe(Effect.flip);

      expect(
        revoked.revokedAt && DateTime.toEpochMillis(revoked.revokedAt),
      ).toBe(start + hour);
      expect(listed.keys).toEqual([revoked]);
      expect(missing).toBeInstanceOf(ApiKeyNotFound);
      const log = yield* OperatorLog;
      const [failed, succeeded] = (yield* log.list({ limit: 2 })).items;
      expect(succeeded).toMatchObject({
        action: "api-key.revoke",
        target: { kind: "api-key", id: key.id },
        reason: "support ticket 7",
        outcome: "succeeded",
      });
      expect(failed).toMatchObject({ outcome: "failed" });
    }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("The directory's sizes, and names by identifier", () => {
  it.effect(
    "workspaces, people and environments are counted, with those made since a time and those suspended, and nothing is logged",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const people = yield* People;
        const log = yield* OperatorLog;
        const environments = yield* EnvironmentRepository;
        const since = DateTime.makeUnsafe(start + hour);

        const empty = yield* directory.sizes(operator, { since });
        const nobody = yield* people.count(operator, { since });
        yield* acmeEnvironment;
        yield* environments.add(
          new Environment({
            ...acmeProduction,
            id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
            slug: EnvironmentSlug.make("bbbbbbbbbbbb"),
            name: "staging",
          }),
        );
        yield* environments.setSuspendedAt(
          acmeProduction.id,
          DateTime.makeUnsafe(start),
        );

        const sizes = yield* directory.sizes(operator, { since });
        const counted = yield* people.count(operator, { since });
        // Made exactly at the time asked about counts as made since it.
        const later = yield* directory.sizes(operator, {
          since: DateTime.makeUnsafe(start + hour + 1),
        });

        expect(empty).toMatchObject({
          workspaces: 0,
          workspacesCreated: 0,
          environments: 0,
          suspendedEnvironments: 0,
        });
        expect(nobody).toMatchObject({ people: 0, created: 0 });
        expect(sizes).toMatchObject({
          workspaces: 2,
          workspacesCreated: 1,
          environments: 2,
          suspendedEnvironments: 1,
        });
        // Tomas and the operator were made an hour and two after Mara.
        expect(counted).toMatchObject({ people: 3, created: 2 });
        expect(later.workspacesCreated).toBe(0);
        expect((yield* log.list({ limit: 10 })).items).toEqual([]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "names are found for the workspaces and environments the directory still has, and the rest are left out",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        yield* acmeEnvironment;
        const gone = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");
        // More than one statement's worth, so the list is asked in parts.
        const many = Array.from({ length: 1_100 }, (_, n) =>
          WorkspaceId.make(`org_gone_${n}`),
        );

        const found = yield* directory.lookUp(operator, {
          workspaceIds: [
            WorkspaceId.make("org_globex"),
            ...many,
            WorkspaceId.make("org_acme"),
            WorkspaceId.make("org_acme"),
          ],
          environmentIds: [gone, acmeProduction.id],
        });
        const none = yield* directory.lookUp(operator, {
          workspaceIds: [],
          environmentIds: [],
        });

        expect(
          found.workspaces.map((workspace) => workspace.name).sort(),
        ).toEqual(["Acme", "Globex 100%"]);
        expect(found.environments).toEqual([entryOf(acmeProduction)]);
        expect(none.workspaces).toEqual([]);
        expect(none.environments).toEqual([]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("Suspending, resuming and deleting an environment", () => {
  it.effect(
    "a suspension is the store's first and the directory's after, and is logged",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const environments = yield* EnvironmentRepository;
        const store = yield* TestStore;
        yield* TestClock.setTime(start + hour);
        yield* acmeEnvironment;

        const suspended = yield* directory.suspendEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });
        yield* TestClock.adjust("1 minute");
        const again = yield* directory.suspendEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });
        const stored = yield* environments.findById(acmeProduction.id);
        const missing = yield* directory
          .suspendEnvironment(operator, {
            environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD"),
            reason,
          })
          .pipe(Effect.flip);

        const at = (environment: {
          readonly suspendedAt: DateTime.Utc | null;
        }) =>
          environment.suspendedAt &&
          DateTime.toEpochMillis(environment.suspendedAt);
        expect(at(suspended.environment)).toBe(start + hour);
        expect(at(again.environment)).toBe(start + hour);
        expect(Option.map(stored, at)).toEqual(Option.some(start + hour));
        expect(missing).toBeInstanceOf(EnvironmentNotFound);
        expect(yield* Ref.get(store.calls)).toEqual([
          `suspend ${acmeProduction.id}`,
          `suspend ${acmeProduction.id}`,
        ]);
        const log = yield* OperatorLog;
        expect((yield* log.list({ limit: 1 })).items[0]).toMatchObject({
          action: "environment.suspend",
          target: {
            kind: "environment",
            id: acmeProduction.id,
            label: acmeProduction.slug,
          },
          reason: "support ticket 7",
          outcome: "succeeded",
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "when the store cannot be reached the directory is left as it was, and running it again agrees",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const environments = yield* EnvironmentRepository;
        const store = yield* TestStore;
        yield* TestClock.setTime(start);
        yield* acmeEnvironment;

        yield* Ref.set(store.broken, true);
        const failed = yield* directory
          .suspendEnvironment(operator, {
            environmentId: acmeProduction.id,
            reason,
          })
          .pipe(Effect.flip);
        const untouched = yield* environments.findById(acmeProduction.id);
        yield* Ref.set(store.broken, false);
        yield* directory.suspendEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });
        const resumed = yield* directory.resumeEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });
        const stored = yield* environments.findById(acmeProduction.id);

        expect(failed._tag).toBe("PersistenceError");
        expect(Option.map(untouched, (found) => found.suspendedAt)).toEqual(
          Option.some(null),
        );
        expect(resumed.environment.suspendedAt).toBeNull();
        expect(Option.map(stored, (found) => found.suspendedAt)).toEqual(
          Option.some(null),
        );
        expect((yield* Ref.get(store.suspended)).size).toBe(0);
        const log = yield* OperatorLog;
        const [resume, suspend, broken] = (yield* log.list({ limit: 3 })).items;
        expect(resume).toMatchObject({
          action: "environment.resume",
          outcome: "succeeded",
        });
        expect(suspend).toMatchObject({ outcome: "succeeded" });
        expect(broken).toMatchObject({
          action: "environment.suspend",
          outcome: "failed",
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a delete needs the environment's slug, and removes its keys and record before its data",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const environments = yield* EnvironmentRepository;
        const keys = yield* ApiKeyRepository;
        const store = yield* TestStore;
        yield* TestClock.setTime(start);
        const key = yield* acmeEnvironment;

        const withoutSlug = yield* directory
          .deleteEnvironment(operator, {
            environmentId: acmeProduction.id,
            reason,
          })
          .pipe(Effect.flip);
        const wrongSlug = yield* directory
          .deleteEnvironment(operator, {
            environmentId: acmeProduction.id,
            slug: EnvironmentSlug.make("bbbbbbbbbbbb"),
            reason,
          })
          .pipe(Effect.flip);
        const purgedBefore = yield* Ref.get(store.purged);
        yield* directory.deleteEnvironment(operator, {
          environmentId: acmeProduction.id,
          slug: acmeProduction.slug,
          reason,
        });

        expect(withoutSlug).toBeInstanceOf(EnvironmentSlugMismatch);
        expect(wrongSlug).toBeInstanceOf(EnvironmentSlugMismatch);
        expect(purgedBefore).toEqual([]);
        expect(
          Option.isNone(yield* environments.findById(acmeProduction.id)),
        ).toBe(true);
        expect(
          Option.isNone(yield* environments.findBySlug(acmeProduction.slug)),
        ).toBe(true);
        expect(Option.isNone(yield* keys.findById(key.id))).toBe(true);
        expect(yield* keys.findBySecretHash("a-hash-nobody-sees")).toEqual(
          Option.none(),
        );
        expect(yield* Ref.get(store.purged)).toEqual([acmeProduction.id]);
        const log = yield* OperatorLog;
        expect((yield* log.list({ limit: 1 })).items[0]).toMatchObject({
          action: "environment.delete",
          target: {
            kind: "environment",
            id: acmeProduction.id,
            label: acmeProduction.slug,
          },
          reason: "support ticket 7",
          outcome: "succeeded",
        });
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "a delete that stopped after the record went is finished by deleting again, without a slug",
    () =>
      Effect.gen(function* () {
        const directory = yield* TenantDirectory;
        const store = yield* TestStore;
        yield* TestClock.setTime(start);
        yield* acmeEnvironment;

        yield* Ref.set(store.broken, true);
        const failed = yield* directory
          .deleteEnvironment(operator, {
            environmentId: acmeProduction.id,
            slug: acmeProduction.slug,
            reason,
          })
          .pipe(Effect.flip);
        yield* Ref.set(store.broken, false);
        yield* directory.deleteEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });
        yield* directory.deleteEnvironment(operator, {
          environmentId: acmeProduction.id,
          reason,
        });

        expect(failed._tag).toBe("PersistenceError");
        expect(yield* Ref.get(store.purged)).toEqual([
          acmeProduction.id,
          acmeProduction.id,
        ]);
        expect(
          (yield* directory
            .getEnvironment(operator, acmeProduction.id)
            .pipe(Effect.flip))._tag,
        ).toBe("EnvironmentNotFound");
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});
