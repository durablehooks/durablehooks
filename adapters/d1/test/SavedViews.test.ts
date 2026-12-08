/**
 * Saved views, run for real against SQLite in memory: a person saves,
 * lists, renames, saves again and removes their own; nobody else, in the
 * workspace or out of it, reaches them; a key is refused; a stack with
 * sign-in off has its developer's; at most 50 a person in an environment,
 * kept by the insert itself; and an operator's delete of the environment
 * takes them with it.
 */
import { describe, expect } from "bun:test";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Access } from "@durablehooks/tenancy/application/Access";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { SavedViewRepository } from "@durablehooks/tenancy/application/SavedViewRepository";
import { SavedViews } from "@durablehooks/tenancy/application/SavedViews";
import { TenantDirectory } from "@durablehooks/tenancy/application/TenantDirectory";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import {
  Anyone,
  KeyHolder,
  type Principal,
} from "@durablehooks/tenancy/domain/Principal";
import * as SavedView from "@durablehooks/tenancy/domain/SavedView";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import {
  controlPlaneLayer,
  mara,
  operator,
  TestLayer,
  tomas,
} from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);

/** Mara's workspace with one environment in it. */
const maraEnvironment = Effect.gen(function* () {
  const workspace = yield* (yield* Workspaces).create(mara, { name: "Acme" });
  return yield* (yield* Environments).create(mara, {
    workspaceId: workspace.id,
    name: "production",
  });
});

const failed = {
  name: "Failed to app",
  screen: "deliveries",
  search: { status: "failed", destination: "app" },
} as const;

describe("Saved views", () => {
  it.effect(
    "a person saves a view, renames it, saves it again and removes it",
    () =>
      Effect.gen(function* () {
        const views = yield* SavedViews;
        yield* TestClock.setTime(start);
        const environment = yield* maraEnvironment;

        const saved = yield* views.create(mara, environment.id, {
          name: "  Stripe, held  ",
          screen: "requests",
          search: { source: "stripe", verification: "failed", q: "" },
        });
        yield* TestClock.adjust("1 minute");
        const renamed = yield* views.update(mara, environment.id, saved.id, {
          name: "Held from Stripe",
        });
        const resaved = yield* views.update(mara, environment.id, saved.id, {
          search: { source: "stripe", columns: "data.object.amount" },
        });
        const listed = yield* views.list(mara, environment.id);
        yield* views.remove(mara, environment.id, saved.id);
        const again = yield* views
          .remove(mara, environment.id, saved.id)
          .pipe(Effect.flip);

        expect(saved.id).toMatch(/^view_/);
        // Trimmed, and an empty value left out as an address leaves it.
        expect(saved.name).toBe("Stripe, held");
        expect(saved.search).toEqual({
          source: "stripe",
          verification: "failed",
        });
        expect(saved.owner).toBe(SavedView.ownerOf(mara.userId));
        expect(renamed.name).toBe("Held from Stripe");
        expect(renamed.search).toEqual(saved.search);
        expect(DateTime.toEpochMillis(renamed.updatedAt)).toBe(start + 60_000);
        expect(DateTime.toEpochMillis(renamed.createdAt)).toBe(start);
        expect(resaved.name).toBe("Held from Stripe");
        expect(resaved.search).toEqual({
          source: "stripe",
          columns: "data.object.amount",
        });
        expect(listed).toEqual([resaved]);
        expect(yield* views.list(mara, environment.id)).toEqual([]);
        expect(again).toBeInstanceOf(SavedView.SavedViewNotFound);
      }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect("views are listed oldest first", () =>
    Effect.gen(function* () {
      const views = yield* SavedViews;
      yield* TestClock.setTime(start);
      const environment = yield* maraEnvironment;
      const first = yield* views.create(mara, environment.id, failed);
      yield* TestClock.adjust("1 second");
      const second = yield* views.create(mara, environment.id, {
        ...failed,
        name: "Pending",
        search: { status: "pending" },
      });

      expect(
        (yield* views.list(mara, environment.id)).map((view) => view.id),
      ).toEqual([first.id, second.id]);
    }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect(
    "a name or a search a view cannot have is refused, saying why",
    () =>
      Effect.gen(function* () {
        const views = yield* SavedViews;
        const environment = yield* maraEnvironment;
        const refused = (input: {
          readonly name: string;
          readonly screen: SavedView.SavedViewScreen;
          readonly search: Record<string, string>;
        }) => views.create(mara, environment.id, input).pipe(Effect.flip);

        const blank = yield* refused({ ...failed, name: "   " });
        const long = yield* refused({ ...failed, name: "x".repeat(61) });
        const page = yield* refused({
          name: "A page",
          screen: "requests",
          search: { before: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" },
        });
        const open = yield* refused({
          name: "Open",
          screen: "deliveries",
          search: { request: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" },
        });
        const otherScreens = yield* refused({
          name: "Search on deliveries",
          screen: "deliveries",
          search: { q: "amount:100" },
        });
        const huge = yield* refused({
          name: "Huge",
          screen: "requests",
          search: { q: "x".repeat(501) },
        });
        // Sixty characters, of any kind, is a name.
        const sixty = yield* views.create(mara, environment.id, {
          ...failed,
          name: "é".repeat(60),
        });

        for (const error of [blank, long]) {
          expect(error).toMatchObject({
            _tag: "InvalidSavedView",
            field: "name",
          });
        }
        for (const error of [page, open, otherScreens, huge]) {
          expect(error).toMatchObject({
            _tag: "InvalidSavedView",
            field: "search",
          });
        }
        expect(otherScreens).toMatchObject({
          message: expect.stringContaining('cannot keep "q"'),
        });
        expect(sixty.name).toHaveLength(60);
        expect(yield* views.list(mara, environment.id)).toEqual([sixty]);
      }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect("saving again keeps a view to its own screen's keys", () =>
    Effect.gen(function* () {
      const views = yield* SavedViews;
      const environment = yield* maraEnvironment;
      const saved = yield* views.create(mara, environment.id, failed);

      const refused = yield* views
        .update(mara, environment.id, saved.id, { search: { q: "x" } })
        .pipe(Effect.flip);

      expect(refused).toMatchObject({ _tag: "InvalidSavedView" });
      expect(yield* views.list(mara, environment.id)).toEqual([saved]);
    }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect(
    "a person has at most 50 in an environment, and the next is refused",
    () =>
      Effect.gen(function* () {
        const views = yield* SavedViews;
        const environment = yield* maraEnvironment;
        // Fifty at once, as many tabs would: the insert keeps the count.
        yield* Effect.all(
          Array.from({ length: SavedView.maxPerEnvironment }, (_, index) =>
            views.create(mara, environment.id, {
              ...failed,
              name: `View ${index}`,
            }),
          ),
          { concurrency: 10 },
        );

        const refused = yield* views
          .create(mara, environment.id, failed)
          .pipe(Effect.flip);
        const repository = yield* SavedViewRepository;
        // The insert itself refuses, whoever asks it.
        const past = yield* repository.add(
          new SavedView.SavedView({
            id: yield* SavedView.generate,
            environmentId: environment.id,
            owner: SavedView.ownerOf(mara.userId),
            name: "past the limit",
            screen: "requests",
            search: {},
            createdAt: DateTime.makeUnsafe(start),
            updatedAt: DateTime.makeUnsafe(start),
          }),
          SavedView.maxPerEnvironment,
        );

        expect(refused).toMatchObject({ _tag: "TooManySavedViews", max: 50 });
        expect(past).toBe(false);
        expect(yield* views.list(mara, environment.id)).toHaveLength(50);
      }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect(
    "only their owner reaches them: not another person, nor a key",
    () =>
      Effect.gen(function* () {
        const views = yield* SavedViews;
        const environment = yield* maraEnvironment;
        const saved = yield* views.create(mara, environment.id, failed);
        const key = new KeyHolder({
          keyId: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
          environmentId: environment.id,
        });

        const stranger = yield* views
          .list(tomas, environment.id)
          .pipe(Effect.flip);
        const strangerRemoves = yield* views
          .remove(tomas, environment.id, saved.id)
          .pipe(Effect.flip);
        const byKey = yield* views.list(key, environment.id).pipe(Effect.flip);
        const keySaves = yield* views
          .create(key, environment.id, failed)
          .pipe(Effect.flip);
        // Another member of the workspace has views of their own, and
        // none of hers: the store matches the owner with the identifier.
        const repository = yield* SavedViewRepository;
        const member = SavedView.ownerOf(tomas.userId);
        const theirs = yield* repository.list(environment.id, member);
        const renamed = yield* repository.update(
          { environmentId: environment.id, owner: member, id: saved.id },
          { name: "mine now" },
          DateTime.makeUnsafe(start),
        );
        const removed = yield* repository.remove({
          environmentId: environment.id,
          owner: member,
          id: saved.id,
        });

        expect(stranger._tag).toBe("Forbidden");
        expect(strangerRemoves._tag).toBe("Forbidden");
        expect(byKey).toMatchObject({
          _tag: "Forbidden",
          message: expect.stringContaining("API keys have no saved views"),
        });
        expect(keySaves._tag).toBe("Forbidden");
        expect(theirs).toEqual([]);
        expect(renamed._tag).toBe("None");
        expect(removed).toBe(false);
        expect(yield* views.list(mara, environment.id)).toEqual([saved]);
      }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect("a view of one environment is not reached through another", () =>
    Effect.gen(function* () {
      const views = yield* SavedViews;
      const environment = yield* maraEnvironment;
      const other = yield* (yield* Environments).create(mara, {
        workspaceId: environment.workspaceId,
        name: "staging",
      });
      const saved = yield* views.create(mara, environment.id, failed);

      const elsewhere = yield* views
        .update(mara, other.id, saved.id, { name: "moved" })
        .pipe(Effect.flip);

      expect(elsewhere).toBeInstanceOf(SavedView.SavedViewNotFound);
      expect(yield* views.list(mara, other.id)).toEqual([]);
    }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );

  it.effect("with sign-in off the stack's developer has views, as local", () =>
    Effect.gen(function* () {
      const views = yield* SavedViews;
      const anyone = new Anyone();
      const saved = yield* views.create(anyone, localEnvironment, failed);

      expect(saved.owner).toBe(SavedView.localOwner);
      expect(yield* views.list(anyone, localEnvironment)).toEqual([saved]);
    }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );
});

describe("Access.toOwnViews", () => {
  it.effect(
    "whose views each kind of caller manages, or why they are refused",
    () =>
      Effect.gen(function* () {
        const access = yield* Access;
        const environment = yield* maraEnvironment;
        const key = new KeyHolder({
          keyId: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
          environmentId: environment.id,
        });
        const asked = (principal: Principal) =>
          access.toOwnViews(principal, environment.id).pipe(
            Effect.match({
              onSuccess: (owner) => ({ owner }),
              onFailure: (error) => ({ refused: error._tag }),
            }),
          );

        const table = [
          ["sign-in off", new Anyone()],
          ["a member", mara],
          ["not a member", tomas],
          ["a key of the environment", key],
        ] as const;
        const answers: Record<string, unknown> = {};
        for (const [who, principal] of table) {
          answers[who] = yield* asked(principal);
        }

        expect(answers).toEqual({
          "sign-in off": { owner: "local" },
          "a member": { owner: "user_mara" },
          "not a member": { refused: "Forbidden" },
          "a key of the environment": { refused: "Forbidden" },
        });
      }).pipe(Effect.provide([TestLayer, SecureRandom.layerWebCrypto])),
  );
});

describe("Deleting an environment", () => {
  const acme = new Environment({
    id: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    workspaceId: WorkspaceId.make("org_acme"),
    slug: EnvironmentSlug.make("aaaaaaaaaaaa"),
    name: "production",
    createdAt: DateTime.makeUnsafe(start),
    suspendedAt: null,
    machine: null,
    localTo: null,
  });
  const otherId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");

  it.effect(
    "an operator's delete removes every person's views of it, and is harmless to repeat",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        yield* (yield* EnvironmentRepository).add(acme);
        const repository = yield* SavedViewRepository;
        const view = (environmentId: EnvironmentId, owner: string) =>
          Effect.gen(function* () {
            return new SavedView.SavedView({
              id: yield* SavedView.generate,
              environmentId,
              owner: SavedView.SavedViewOwner.make(owner),
              name: "Failed",
              screen: "deliveries",
              search: { status: "failed" },
              createdAt: DateTime.makeUnsafe(start),
              updatedAt: DateTime.makeUnsafe(start),
            });
          });
        const kept = yield* view(otherId, "user_mara");
        for (const added of [
          yield* view(acme.id, "user_mara"),
          yield* view(acme.id, "user_tomas"),
          kept,
        ]) {
          yield* repository.add(added, SavedView.maxPerEnvironment);
        }
        const directory = yield* TenantDirectory;
        const reason = Reason.make("tenant asked");

        yield* directory.deleteEnvironment(operator, {
          environmentId: acme.id,
          slug: acme.slug,
          reason,
        });
        yield* directory.deleteEnvironment(operator, {
          environmentId: acme.id,
          reason,
        });

        for (const owner of ["user_mara", "user_tomas"]) {
          expect(
            yield* repository.list(
              acme.id,
              SavedView.SavedViewOwner.make(owner),
            ),
          ).toEqual([]);
        }
        expect(
          yield* repository.list(
            otherId,
            SavedView.SavedViewOwner.make("user_mara"),
          ),
        ).toEqual([kept]);
      }).pipe(Effect.provide([controlPlaneLayer, SecureRandom.layerWebCrypto])),
  );
});
