/**
 * What the notifier keeps and reads in the control database, run for real
 * against SQLite in memory with our migrations applied (and Better Auth's
 * `user` table, as it makes it):
 *
 * - `notice_cooldowns` (`CooldownRepositoryD1`): a finding said keeps when
 *   it was first said and moves when it was last; forgetting removes only
 *   the keys given, and a key with no entry is passed over; more keys than
 *   a statement may bind are one statement.
 * - Accounts made by domain (`PeopleRepository.signUpsByDomain`): counted
 *   in the window and no other, by the domain in lower case, only domains
 *   with at least as many as asked, most first, and never an address.
 */
import { describe, expect } from "bun:test";
import { CooldownRepository } from "@durablehooks/notices/application/CooldownRepository";
import { PeopleRepository } from "@durablehooks/tenancy/application/PeopleRepository";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer } from "effect";
import * as CooldownRepositoryD1 from "../src/CooldownRepositoryD1.ts";
import * as PeopleRepositoryD1 from "../src/PeopleRepositoryD1.ts";
import { signInSystem, TestDatabaseWithSignIn } from "./support.ts";

const layer = Layer.mergeAll(
  CooldownRepositoryD1.layer,
  PeopleRepositoryD1.layer,
).pipe(Layer.provideMerge(TestDatabaseWithSignIn));

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("CooldownRepositoryD1", () => {
  it.effect(
    "keeps when a finding was first said, and moves when it was last",
    () =>
      Effect.gen(function* () {
        const repository = yield* CooldownRepository;
        yield* repository.said({
          key: "canary",
          check: "canary",
          at: at("2026-12-01T09:00:00Z"),
        });
        yield* repository.said({
          key: "canary",
          check: "canary",
          at: at("2026-12-01T10:00:00Z"),
        });
        const [entry, ...rest] = yield* repository.list;
        expect(rest).toEqual([]);
        expect(entry?.key).toBe("canary");
        expect(entry?.check).toBe("canary");
        expect(entry?.firstAt).toEqual(at("2026-12-01T09:00:00Z"));
        expect(entry?.lastAt).toEqual(at("2026-12-01T10:00:00Z"));
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "forgets only the keys given, and passes over one it does not have",
    () =>
      Effect.gen(function* () {
        const repository = yield* CooldownRepository;
        for (const key of ["storage:env_a", "storage:env_b", "operators"]) {
          yield* repository.said({
            key,
            check: key === "operators" ? "operators" : "storage",
            at: at("2026-12-01T09:00:00Z"),
          });
        }
        yield* repository.forget(["storage:env_a", "operators", "never-said"]);
        expect((yield* repository.list).map((entry) => entry.key)).toEqual([
          "storage:env_b",
        ]);
        yield* repository.forget([]);
        expect(yield* repository.list).toHaveLength(1);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("forgets more keys than a statement may bind, in one", () =>
    Effect.gen(function* () {
      const repository = yield* CooldownRepository;
      const keys = Array.from(
        { length: 150 },
        (_, n) => `stuck-action:opa_${n}`,
      );
      for (const key of keys) {
        yield* repository.said({
          key,
          check: "stuck-action",
          at: at("2026-12-01T09:00:00Z"),
        });
      }
      yield* repository.forget(keys);
      expect(yield* repository.list).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("PeopleRepository.signUpsByDomain", () => {
  it.effect(
    "counts the accounts made in the window by domain, the busiest first",
    () =>
      Effect.gen(function* () {
        const people = yield* PeopleRepository;
        const accounts: ReadonlyArray<readonly [string, string]> = [
          ["a1@Acme.test", "2026-12-01T09:00:00Z"],
          ["a2@acme.test", "2026-12-01T09:10:00Z"],
          ["a3@ACME.TEST", "2026-12-01T09:59:59.999Z"],
          ["g1@globex.test", "2026-12-01T09:20:00Z"],
          ["g2@globex.test", "2026-12-01T09:30:00Z"],
          ["solo@initech.test", "2026-12-01T09:30:00Z"],
          // Outside the window: just before it, and at its end.
          ["early@acme.test", "2026-12-01T08:59:59.999Z"],
          ["late@acme.test", "2026-12-01T10:00:00Z"],
        ];
        for (const [index, [email, iso]] of accounts.entries()) {
          yield* signInSystem.user({
            id: `user_${index}`,
            email,
            at: Date.parse(iso),
          });
        }
        const window = {
          from: at("2026-12-01T09:00:00Z"),
          until: at("2026-12-01T10:00:00Z"),
        };
        expect(
          yield* people.signUpsByDomain({ ...window, atLeast: 2 }),
        ).toEqual([
          { domain: "acme.test", count: 3 },
          { domain: "globex.test", count: 2 },
        ]);
        expect(
          yield* people.signUpsByDomain({ ...window, atLeast: 1 }),
        ).toEqual([
          { domain: "acme.test", count: 3 },
          { domain: "globex.test", count: 2 },
          { domain: "initech.test", count: 1 },
        ]);
        expect(
          yield* people.signUpsByDomain({ ...window, atLeast: 5 }),
        ).toEqual([]);
      }).pipe(Effect.provide(layer)),
  );
});
