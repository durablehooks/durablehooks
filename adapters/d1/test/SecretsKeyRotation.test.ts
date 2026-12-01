/**
 * Rotating the secrets key from the control plane, run for real against
 * SQLite in memory with the environments' stores a stand-in: what the
 * service runs with, read through the first environment that answers, and
 * the walk that asks every environment to re-encrypt, a page at a time.
 * Each page is in the operator log; asking what the service runs with is
 * not.
 */
import { describe, expect } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import {
  resealConcurrency,
  resealPageSize,
  SecretsKeyRotation,
} from "@durablehooks/tenancy/application/SecretsKeyRotation";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { controlPlaneLayer, operator, TestStore } from "./support.ts";

const start = Date.UTC(2026, 11, 1, 12, 0, 0);
const reason = Reason.make("rotating to version 2");

/** The `index`th environment's identifier: they sort in this order. */
const idOf = (index: number) =>
  EnvironmentId.make(
    `env_01JDK3V8Q2Z5X7W9B4N6M${String(index).padStart(5, "0")}`,
  );

/** `count` environments in the directory, in one workspace. */
const environmentsMade = (count: number) =>
  Effect.gen(function* () {
    const environments = yield* EnvironmentRepository;
    // Added out of order: the walk goes by identifier, not by when.
    for (let index = count - 1; index >= 0; index--) {
      yield* environments.add(
        new Environment({
          id: idOf(index),
          workspaceId: WorkspaceId.make("org_acme"),
          slug: EnvironmentSlug.make(`e${String(index).padStart(11, "0")}`),
          name: `environment ${index}`,
          createdAt: DateTime.makeUnsafe(start),
          suspendedAt: null,
          machine: null,
          localTo: null,
        }),
      );
    }
    return Array.from({ length: count }, (_, index) => idOf(index));
  });

/** Every page of a walk, from the start, until there is no next. */
const walk = Effect.gen(function* () {
  const rotation = yield* SecretsKeyRotation;
  const pages = [];
  let after: EnvironmentId | undefined;
  do {
    const page = yield* rotation.reseal(operator, { after, reason });
    pages.push(page);
    after = page.next ?? undefined;
  } while (after !== undefined);
  return pages;
});

describe("What the service runs with", () => {
  it.effect(
    "is read through the first environment that answers, and not logged",
    () =>
      Effect.gen(function* () {
        const rotation = yield* SecretsKeyRotation;
        const store = yield* TestStore;
        const log = yield* OperatorLog;
        yield* TestClock.setTime(start);
        const [first, second] = yield* environmentsMade(4);

        yield* Ref.set(store.refusing, new Map([[first!, "unreachable"]]));
        const read = yield* rotation.keysInUse(operator);

        expect(read).toEqual({
          environments: 4,
          reading: {
            _tag: "Answered",
            environmentId: second!,
            sealing: 2,
            keys: [
              { version: 1, fingerprint: "1111aaaa2222bbbb" },
              { version: 2, fingerprint: "3333cccc4444dddd" },
            ],
          },
        });
        expect(yield* Ref.get(store.calls)).toEqual([
          `secretsKeys ${first}`,
          `secretsKeys ${second}`,
        ]);
        expect((yield* log.list({ limit: 10 })).items).toEqual([]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("says when there is no environment to ask", () =>
    Effect.gen(function* () {
      const rotation = yield* SecretsKeyRotation;
      expect(yield* rotation.keysInUse(operator)).toEqual({
        environments: 0,
        reading: { _tag: "NoEnvironment" },
      });
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "says when none answers, and why the last did not, asking three at most",
    () =>
      Effect.gen(function* () {
        const rotation = yield* SecretsKeyRotation;
        const store = yield* TestStore;
        const ids = yield* environmentsMade(5);
        yield* Ref.set(
          store.refusing,
          new Map([
            [ids[0]!, "unreachable" as const],
            [ids[1]!, "gone" as const],
            [ids[2]!, "storage" as const],
          ]),
        );

        expect(yield* rotation.keysInUse(operator)).toEqual({
          environments: 5,
          reading: { _tag: "Unanswered", asked: 2, reason: "storage" },
        });
        expect(yield* Ref.get(store.calls)).toHaveLength(3);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );
});

describe("Re-encrypting every environment", () => {
  it.effect(
    "goes a page at a time in the order of the identifiers, a few at once, and a second walk finds nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* TestStore;
        yield* TestClock.setTime(start);
        const ids = yield* environmentsMade(resealPageSize + 3);
        yield* Ref.set(
          store.underOlderKey,
          new Map([
            [ids[0]!, 2],
            [ids[resealPageSize + 1]!, 3],
          ]),
        );

        const first = yield* walk;
        const calls = yield* Ref.get(store.calls);
        const second = yield* walk;

        expect(first).toEqual([
          {
            asked: resealPageSize,
            resealed: 2,
            unreadable: [],
            notAsked: [],
            next: ids[resealPageSize - 1]!,
          },
          { asked: 3, resealed: 3, unreadable: [], notAsked: [], next: null },
        ]);
        expect(calls).toEqual(ids.map((id) => `resealSecrets ${id}`));
        expect(yield* Ref.get(store.mostAtOnce)).toBe(resealConcurrency);
        // Harmless to repeat: everything is under the sealing version now.
        expect(second.map((page) => page.resealed)).toEqual([0, 0]);
        expect(second.map((page) => page.asked)).toEqual([resealPageSize, 3]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect(
    "says which environments hold secrets that did not decrypt and which could not be asked; a deleted one is done",
    () =>
      Effect.gen(function* () {
        const store = yield* TestStore;
        const ids = yield* environmentsMade(4);
        yield* Ref.set(store.underOlderKey, new Map([[ids[3]!, 1]]));
        yield* Ref.set(store.unreadable, new Map([[ids[0]!, 2]]));
        yield* Ref.set(
          store.refusing,
          new Map([
            [ids[1]!, "key-unavailable" as const],
            [ids[2]!, "gone" as const],
          ]),
        );

        expect(yield* walk).toEqual([
          {
            asked: 4,
            resealed: 1,
            unreadable: [{ environmentId: ids[0]!, count: 2 }],
            notAsked: [{ environmentId: ids[1]!, reason: "key-unavailable" }],
            next: null,
          },
        ]);
      }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("with no environment, a page asks nobody and is the last", () =>
    Effect.gen(function* () {
      expect(yield* walk).toEqual([
        { asked: 0, resealed: 0, unreadable: [], notAsked: [], next: null },
      ]);
    }).pipe(Effect.provide(controlPlaneLayer)),
  );

  it.effect("logs each page with the reason and no target", () =>
    Effect.gen(function* () {
      const log = yield* OperatorLog;
      yield* TestClock.setTime(start);
      yield* environmentsMade(resealPageSize + 1);

      yield* walk;
      const rows = (yield* log.list({ limit: 10 })).items;

      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).toMatchObject({
          action: "secrets-key.reseal",
          operatorEmail: operator.email,
          target: null,
          reason: "rotating to version 2",
          outcome: "succeeded",
        });
      }
    }).pipe(Effect.provide(controlPlaneLayer)),
  );
});
