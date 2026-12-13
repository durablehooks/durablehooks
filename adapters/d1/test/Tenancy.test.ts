/**
 * Workspaces, environments and API keys, run for real against SQLite in
 * memory: who can create what, and who is refused; the machine an
 * environment was last listened to from, as the directory keeps it; and a
 * member's local environment, made once however often it is asked for.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Access, Forbidden } from "@durablehooks/tenancy/application/Access";
import {
  ApiKeyNotFound,
  ApiKeys,
} from "@durablehooks/tenancy/application/ApiKeys";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { useRecordedEvery } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { Anyone, KeyHolder } from "@durablehooks/tenancy/domain/Principal";
import { sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as EnvironmentRepositoryD1 from "../src/EnvironmentRepositoryD1.ts";
import { apiKeys, environments as environmentsTable } from "../src/schema.ts";
import { mara, signInSystem, TestLayer, tomas } from "./support.ts";

const start = Date.UTC(2026, 10, 27, 12, 0, 0);

/** Mara's workspace with one environment in it. */
const maraEnvironment = Effect.gen(function* () {
  const workspaces = yield* Workspaces;
  const environments = yield* Environments;
  const workspace = yield* workspaces.create(mara, { name: "Acme" });
  const environment = yield* environments.create(mara, {
    workspaceId: workspace.id,
    name: "production",
  });
  return { workspace, environment };
});

/** A key issued by Mara for her environment, as a request would carry it. */
const maraKey = Effect.gen(function* () {
  const keys = yield* ApiKeys;
  const { environment } = yield* maraEnvironment;
  const issued = yield* keys.issue(mara, {
    environmentId: environment.id,
    name: "ci",
  });
  return { environment, issued, secret: issued.secret };
});

const unknownEnvironment = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

describe("Workspaces and environments", () => {
  it.effect("a person sees the workspaces they are in, and only those", () =>
    Effect.gen(function* () {
      const workspaces = yield* Workspaces;
      const acme = yield* workspaces.create(mara, { name: "Acme" });
      yield* workspaces.create(tomas, { name: "Globex" });

      expect(yield* workspaces.list(mara)).toEqual([acme]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the switcher lists only current memberships, including empty workspaces",
    () =>
      Effect.gen(function* () {
        const workspaces = yield* Workspaces;
        const environments = yield* Environments;
        const { workspace, environment } = yield* maraEnvironment;
        const empty = yield* workspaces.create(mara, { name: "Empty" });
        const other = yield* workspaces.create(tomas, { name: "Private" });
        yield* environments.create(tomas, {
          workspaceId: other.id,
          name: "private",
        });
        const local = yield* environments.local(mara, workspace.id);
        yield* signInSystem.member({
          organizationId: workspace.id,
          userId: tomas.userId,
          role: "member",
          at: start,
        });
        const shared = {
          workspace,
          environments: yield* environments.list(mara, workspace.id),
        };
        expect(shared.environments).toHaveLength(2);
        expect(shared.environments).toContainEqual(local);
        expect(yield* workspaces.places(mara)).toEqual([
          shared,
          { workspace: empty, environments: [] },
        ]);
        expect(yield* workspaces.places(tomas)).toContainEqual(shared);
        expect(yield* environments.get(tomas, environment.id)).toEqual(
          environment,
        );

        const db = yield* ControlDatabase;
        yield* db.run(
          sql`delete from member where "organizationId" = ${workspace.id} and "userId" = ${tomas.userId}`,
        );
        expect(
          (yield* workspaces.places(tomas)).map((p) => p.workspace),
        ).toEqual([other]);
        expect(
          yield* Effect.flip(environments.get(tomas, environment.id)),
        ).toEqual(
          yield* Effect.flip(environments.get(tomas, unknownEnvironment)),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an environment gets an identifier and a slug, and is found by either",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        yield* TestClock.setTime(start);
        const { workspace, environment } = yield* maraEnvironment;

        expect(environment.id).toMatch(/^env_/);
        expect(environment.slug).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
        expect(DateTime.toEpochMillis(environment.createdAt)).toBe(start);
        expect(yield* environments.list(mara, workspace.id)).toEqual([
          environment,
        ]);
        expect(yield* environments.get(mara, environment.id)).toEqual(
          environment,
        );
        expect(yield* environments.bySlug(environment.slug)).toEqual(
          Option.some(environment),
        );
        expect(
          yield* environments.bySlug(EnvironmentSlug.make("aaaaaaaaaaaa")),
        ).toEqual(Option.none());
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a member sees who is in their workspace, and nobody else does",
    () =>
      Effect.gen(function* () {
        const workspaces = yield* Workspaces;
        const acme = yield* workspaces.create(mara, { name: "Acme" });

        const members = yield* workspaces.members(mara, acme.id);
        const refused = yield* Effect.flip(workspaces.members(tomas, acme.id));

        expect(members.map((member) => member.userId)).toEqual([mara.userId]);
        expect(members[0]?.role).toBe("owner");
        expect(refused._tag).toBe("Forbidden");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("someone outside a workspace can do nothing in it", () =>
    Effect.gen(function* () {
      const environments = yield* Environments;
      const access = yield* Access;
      const { workspace, environment } = yield* maraEnvironment;

      const refusals = yield* Effect.all([
        environments.list(tomas, workspace.id).pipe(Effect.flip),
        environments
          .create(tomas, { workspaceId: workspace.id, name: "mine" })
          .pipe(Effect.flip),
        access.toEnvironment(tomas, environment.id).pipe(Effect.flip),
      ]);

      for (const refusal of refusals) {
        expect(refusal).toBeInstanceOf(Forbidden);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a refusal reads the same whether or not the environment exists",
    () =>
      Effect.gen(function* () {
        const access = yield* Access;
        const { environment } = yield* maraEnvironment;

        const theirs = yield* access
          .toEnvironment(tomas, environment.id)
          .pipe(Effect.flip);
        const nobodys = yield* access
          .toEnvironment(tomas, unknownEnvironment)
          .pipe(Effect.flip);

        expect(theirs).toEqual(nobodys);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "with sign-in off anyone reaches any environment, and there are no workspaces",
    () =>
      Effect.gen(function* () {
        const access = yield* Access;
        const workspaces = yield* Workspaces;
        const anyone = new Anyone();

        yield* access.toEnvironment(anyone, unknownEnvironment);
        const refusal = yield* workspaces.list(anyone).pipe(Effect.flip);

        expect(refusal).toBeInstanceOf(Forbidden);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("The machine an environment was last listened to from", () => {
  const machineOf = (id: EnvironmentId) =>
    Effect.gen(function* () {
      const environments = yield* Environments;
      return (yield* environments.get(mara, id)).machine;
    });

  /** The tenancy use cases, and the repository itself on the same database. */
  const WithRepository = EnvironmentRepositoryD1.layer.pipe(
    Layer.provideMerge(TestLayer),
  );

  it.effect("a new environment has none", () =>
    Effect.gen(function* () {
      const { environment } = yield* maraEnvironment;

      expect(environment.machine).toBeNull();
      expect(yield* machineOf(environment.id)).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the write is read back with the environment, and a second replaces the first",
    () =>
      Effect.gen(function* () {
        const repository = yield* EnvironmentRepository;
        const db = yield* ControlDatabase;
        const { workspace, environment } = yield* maraEnvironment;
        const desk = new LinkedMachine({
          name: "desk",
          connectedAt: DateTime.makeUnsafe(start),
        });
        const laptop = new LinkedMachine({
          name: "Mara's MacBook",
          connectedAt: DateTime.makeUnsafe(start + 60_000),
        });

        yield* repository.setMachine(environment.id, desk);
        const first = yield* machineOf(environment.id);
        yield* repository.setMachine(environment.id, laptop);
        const rows = yield* db.select().from(environmentsTable);

        expect(first).toEqual(desk);
        expect(yield* machineOf(environment.id)).toEqual(laptop);
        expect(
          (yield* repository.listByWorkspace(workspace.id))[0]?.machine,
        ).toEqual(laptop);
        // Only the machine changed: the rest of the row is as it was.
        expect(rows).toEqual([
          {
            id: environment.id,
            workspaceId: workspace.id,
            slug: environment.slug,
            name: "production",
            createdAt: DateTime.toEpochMillis(environment.createdAt),
            suspendedAt: null,
            machineName: "Mara's MacBook",
            machineConnectedAt: start + 60_000,
            localTo: null,
          },
        ]);
      }).pipe(Effect.provide(WithRepository)),
  );

  it.effect(
    "the first machine is written only over none, and says so; a later one is not the first",
    () =>
      Effect.gen(function* () {
        const repository = yield* EnvironmentRepository;
        const { environment } = yield* maraEnvironment;
        const desk = new LinkedMachine({
          name: "desk",
          connectedAt: DateTime.makeUnsafe(start),
        });
        const laptop = new LinkedMachine({
          name: "laptop",
          connectedAt: DateTime.makeUnsafe(start + 60_000),
        });

        const both = yield* Effect.all(
          [
            repository.setFirstMachine(environment.id, desk),
            repository.setFirstMachine(environment.id, laptop),
          ],
          { concurrency: "unbounded" },
        );

        expect(both.filter(Boolean)).toEqual([true]);
        expect(yield* repository.setFirstMachine(environment.id, laptop)).toBe(
          false,
        );
        expect(
          yield* repository.setFirstMachine(unknownEnvironment, desk),
        ).toBe(false);
        expect(yield* machineOf(environment.id)).toEqual(
          both[0] === true ? desk : laptop,
        );
      }).pipe(Effect.provide(WithRepository)),
  );

  it.effect("writing one for an environment not there changes nothing", () =>
    Effect.gen(function* () {
      const repository = yield* EnvironmentRepository;
      const { environment } = yield* maraEnvironment;

      yield* repository.setMachine(
        unknownEnvironment,
        new LinkedMachine({
          name: "desk",
          connectedAt: DateTime.makeUnsafe(start),
        }),
      );

      expect(yield* repository.findById(unknownEnvironment)).toEqual(
        Option.none(),
      );
      expect(yield* machineOf(environment.id)).toBeNull();
    }).pipe(Effect.provide(WithRepository)),
  );

  it.effect(
    "the use case records the machine and the time it connected, for whoever was let in",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        const keys = yield* ApiKeys;
        yield* TestClock.setTime(start);
        const { environment, secret } = yield* maraKey;
        const holder = Option.getOrThrow(yield* keys.authenticate(secret));

        const first = yield* environments.recordMachine(
          mara,
          environment.id,
          "desk",
        );
        const bySession = yield* environments.get(mara, environment.id);
        yield* TestClock.adjust("5 minutes");
        const second = yield* environments.recordMachine(
          holder,
          environment.id,
          "ci runner",
        );

        // Only the first machine the environment was listened to from is.
        expect([first, second]).toEqual([true, false]);

        expect(bySession.machine).toEqual(
          new LinkedMachine({
            name: "desk",
            connectedAt: DateTime.makeUnsafe(start),
          }),
        );
        expect((yield* environments.get(mara, environment.id)).machine).toEqual(
          new LinkedMachine({
            name: "ci runner",
            connectedAt: DateTime.makeUnsafe(start + 5 * 60_000),
          }),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "with sign-in off there is no directory, and nothing is written",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        const { environment } = yield* maraEnvironment;

        const first = yield* environments.recordMachine(
          new Anyone(),
          environment.id,
          "desk",
        );

        expect(first).toBe(false);
        expect(yield* machineOf(environment.id)).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("A member's local environment", () => {
  /** The tenancy use cases, and the repository itself on the same database. */
  const WithRepository = EnvironmentRepositoryD1.layer.pipe(
    Layer.provideMerge(TestLayer),
  );

  it.effect(
    "it is made the first time it is asked for, and is an ordinary environment",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        yield* TestClock.setTime(start);
        const { workspace, environment: production } = yield* maraEnvironment;

        const local = yield* environments.local(mara, workspace.id);

        expect(local.localTo).toBe(mara.userId);
        expect(local.name).toBe("local");
        expect(local.workspaceId).toBe(workspace.id);
        expect(local.id).toMatch(/^env_/);
        expect(local.slug).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
        expect(local.machine).toBeNull();
        expect(production.localTo).toBeNull();
        expect(yield* environments.list(mara, workspace.id)).toEqual([
          production,
          local,
        ]);
        expect(yield* environments.bySlug(local.slug)).toEqual(
          Option.some(local),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("asked again, or twice at once, it is the same one", () =>
    Effect.gen(function* () {
      const environments = yield* Environments;
      const db = yield* ControlDatabase;
      const { workspace } = yield* maraEnvironment;

      const [one, two] = yield* Effect.all(
        [
          environments.local(mara, workspace.id),
          environments.local(mara, workspace.id),
        ],
        { concurrency: 2 },
      );
      const again = yield* environments.local(mara, workspace.id);
      const rows = yield* db.select().from(environmentsTable);

      expect(two).toEqual(one);
      expect(again).toEqual(one);
      expect(rows.filter((row) => row.localTo !== null)).toHaveLength(1);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the store keeps one per member per workspace, and one for each member",
    () =>
      Effect.gen(function* () {
        const repository = yield* EnvironmentRepository;
        const environments = yield* Environments;
        const { workspace } = yield* maraEnvironment;
        const mine = yield* environments.local(mara, workspace.id);
        const another = (localTo: typeof mara.userId, id: string) =>
          new Environment({
            ...mine,
            id: EnvironmentId.make(id),
            slug: EnvironmentSlug.make(`${id.slice(-11)}x`.toLowerCase()),
            localTo,
          });

        // A second for Mara is not written; one for Tomás beside it is.
        yield* repository.addLocal(
          another(mara.userId, "env_01JDK3V8Q2Z5X7W9B4N6M0R1TA"),
        );
        yield* repository.addLocal(
          another(tomas.userId, "env_01JDK3V8Q2Z5X7W9B4N6M0R1TB"),
        );

        expect(yield* repository.findLocal(workspace.id, mara.userId)).toEqual(
          Option.some(mine),
        );
        expect(
          Option.map(
            yield* repository.findLocal(workspace.id, tomas.userId),
            (found) => found.id,
          ),
        ).toEqual(
          Option.some(EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TB")),
        );
        expect(yield* repository.listByWorkspace(workspace.id)).toHaveLength(3);
      }).pipe(Effect.provide(WithRepository)),
  );

  it.effect(
    "each person's is their own: in their own workspace, and never in one they are not in",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        const workspaces = yield* Workspaces;
        const { workspace: acme } = yield* maraEnvironment;
        const globex = yield* workspaces.create(tomas, { name: "Globex" });

        const maras = yield* environments.local(mara, acme.id);
        const tomass = yield* environments.local(tomas, globex.id);
        const refused = yield* environments
          .local(tomas, acme.id)
          .pipe(Effect.flip);

        expect(maras.localTo).toBe(mara.userId);
        expect(tomass.localTo).toBe(tomas.userId);
        expect(tomass.id).not.toBe(maras.id);
        expect(refused).toBeInstanceOf(Forbidden);
        expect(yield* environments.list(mara, acme.id)).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a key cannot make one, and with sign-in off nobody can", () =>
    Effect.gen(function* () {
      const environments = yield* Environments;
      const keys = yield* ApiKeys;
      const { environment, secret } = yield* maraKey;
      const holder = Option.getOrThrow(yield* keys.authenticate(secret));

      const byKey = yield* environments
        .local(holder, environment.workspaceId)
        .pipe(Effect.flip);
      const signedOut = yield* environments
        .local(new Anyone(), environment.workspaceId)
        .pipe(Effect.flip);

      expect(byKey).toBeInstanceOf(Forbidden);
      expect(byKey.message).toContain("An API key cannot do this");
      expect(signedOut).toBeInstanceOf(Forbidden);
      expect(signedOut.message).toContain("Sign-in is off");
      expect(
        yield* environments.list(mara, environment.workspaceId),
      ).toHaveLength(1);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("API keys", () => {
  it.effect("a key stands for its environment, and no other", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      const access = yield* Access;
      const { environment, issued, secret } = yield* maraKey;

      const holder = Option.getOrThrow(yield* keys.authenticate(secret));
      yield* access.toEnvironment(holder, environment.id);
      const elsewhere = yield* access
        .toEnvironment(holder, unknownEnvironment)
        .pipe(Effect.flip);

      expect(holder).toEqual(
        new KeyHolder({ keyId: issued.key.id, environmentId: environment.id }),
      );
      expect(elsewhere).toBeInstanceOf(Forbidden);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("only its hash is stored", () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      const { issued } = yield* maraKey;

      const rows = yield* db.select().from(apiKeys);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows)).not.toContain(Redacted.value(issued.secret));
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a secret nobody issued, or a session token, is no key", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      yield* maraKey;

      for (const token of ["dh_not-a-real-secret", "a-session-token", ""]) {
        expect(
          Option.isNone(yield* keys.authenticate(Redacted.make(token))),
        ).toBe(true);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a revoked key stops working at once, and stays listed", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      yield* TestClock.setTime(start);
      const { environment, issued, secret } = yield* maraKey;

      const revoked = yield* keys.revoke(mara, {
        environmentId: environment.id,
        keyId: issued.key.id,
      });
      const listed = yield* keys.list(mara, environment.id);

      expect(Option.isNone(yield* keys.authenticate(secret))).toBe(true);
      expect(
        revoked.revokedAt && DateTime.toEpochMillis(revoked.revokedAt),
      ).toBe(start);
      expect(listed).toEqual([revoked]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a key cannot issue, list or revoke keys", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      const { environment, issued, secret } = yield* maraKey;
      const holder = Option.getOrThrow(yield* keys.authenticate(secret));

      const refusals = yield* Effect.all([
        keys
          .issue(holder, { environmentId: environment.id, name: "more" })
          .pipe(Effect.flip),
        keys.list(holder, environment.id).pipe(Effect.flip),
        keys
          .revoke(holder, {
            environmentId: environment.id,
            keyId: issued.key.id,
          })
          .pipe(Effect.flip),
      ]);

      for (const refusal of refusals) {
        expect(refusal).toBeInstanceOf(Forbidden);
      }
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a key is revoked through its own environment only", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      const environments = yield* Environments;
      const { environment, issued } = yield* maraKey;
      const other = yield* environments.create(mara, {
        workspaceId: environment.workspaceId,
        name: "staging",
      });

      const refusal = yield* keys
        .revoke(mara, { environmentId: other.id, keyId: issued.key.id })
        .pipe(Effect.flip);

      expect(refusal).toBeInstanceOf(ApiKeyNotFound);
      expect((yield* keys.list(mara, environment.id))[0]?.revokedAt).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("someone outside the workspace cannot touch its keys", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      const { environment } = yield* maraKey;

      const refusal = yield* keys
        .issue(tomas, { environmentId: environment.id, name: "sneaky" })
        .pipe(Effect.flip);

      expect(refusal).toBeInstanceOf(Forbidden);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a key's use is recorded, at most once a minute", () =>
    Effect.gen(function* () {
      const keys = yield* ApiKeys;
      yield* TestClock.setTime(start);
      const { environment, secret } = yield* maraKey;
      const lastUsed = Effect.map(keys.list(mara, environment.id), (all) =>
        all[0]?.lastUsedAt ? DateTime.toEpochMillis(all[0].lastUsedAt) : null,
      );

      expect(yield* lastUsed).toBeNull();
      yield* keys.authenticate(secret);
      yield* TestClock.adjust("30 seconds");
      yield* keys.authenticate(secret);
      const afterTwoUses = yield* lastUsed;
      yield* TestClock.adjust(useRecordedEvery);
      yield* keys.authenticate(secret);

      expect(afterTwoUses).toBe(start);
      expect(yield* lastUsed).toBe(start + 90_000);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("What a workspace used", () => {
  it.effect(
    "its members and a key of one of its environments may read it, with its environments; nobody else",
    () =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        const workspaces = yield* Workspaces;
        const { environment, secret } = yield* maraKey;
        const holder = Option.getOrThrow(
          yield* (yield* ApiKeys).authenticate(secret),
        );
        const staging = yield* environments.create(mara, {
          workspaceId: environment.workspaceId,
          name: "staging",
        });
        const local = yield* environments.local(mara, environment.workspaceId);
        // Tomas's own workspace, which Mara's key has nothing to do with.
        const other = yield* workspaces.create(tomas, { name: "Globex" });

        const asMara = yield* environments.ofWorkspaceUsage(
          mara,
          environment.workspaceId,
        );
        const asKey = yield* environments.ofWorkspaceUsage(
          holder,
          environment.workspaceId,
        );
        const refused = yield* Effect.all([
          environments
            .ofWorkspaceUsage(tomas, environment.workspaceId)
            .pipe(Effect.flip),
          environments.ofWorkspaceUsage(holder, other.id).pipe(Effect.flip),
          environments
            .ofWorkspaceUsage(new Anyone(), environment.workspaceId)
            .pipe(Effect.flip),
        ]);

        expect(asMara.map((entry) => entry.id)).toEqual([
          environment.id,
          staging.id,
          local.id,
        ]);
        expect(asKey).toEqual(asMara);
        for (const error of refused) {
          expect(error).toBeInstanceOf(Forbidden);
        }
      }).pipe(Effect.provide(TestLayer)),
  );
});
