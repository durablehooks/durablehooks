/** Directory-level OAuth behavior on the actual migrations, including the
 * conditional exchange when multiple clients present the same credential. */
import { expect } from "bun:test";
import { local } from "@durablehooks/kernel/EnvironmentId";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { it } from "@durablehooks/testing/it";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { session } from "../src/authTables.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as Grants from "../src/McpGrants.ts";
import { environments } from "../src/schema.ts";
import { signInSystem, TestDatabaseWithSignIn } from "./support.ts";

const owner = UserId.make("owner"),
  stranger = UserId.make("stranger");
const resource = "https://app.example/mcp";
const client = "registered";
const proof = {
  code: "digest",
  redirect: "https://client.example/callback",
  challenge: "S256",
};
const prepare = Effect.gen(function* () {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  yield* signInSystem.user({ id: owner, email: "owner@example.test", at: now });
  yield* signInSystem.session({ id: "browser", userId: owner, at: now });
  yield* db.insert(environments).values({
    id: local,
    name: "Production",
    slug: "prod",
    workspaceId: "ws",
    createdAt: now,
  });
  yield* Grants.issue({
    id: "grant",
    userId: owner,
    sessionId: "browser",
    environmentId: local,
    clientId: client,
    clientName: "Editor",
    resource,
    scopes: '["webhooks:read"]',
    ...proof,
    codeExpiresAt: now + 120_000,
    expiresAt: now + 3_600_000,
  });
  return {
    access: "access",
    refresh: "refresh",
    family: "family",
    accessExpiresAt: now + 900_000,
  };
});

it.effect(
  "only one matching PKCE exchange succeeds, bound to the client, audience and redirect",
  () =>
    Effect.gen(function* () {
      const next = yield* prepare;
      expect(yield* Grants.find({ id: "grant" }, resource)).toBeUndefined();
      for (const attempt of [
        Grants.exchange("other", resource, proof, next),
        Grants.exchange(client, resource + "/other", proof, next),
        Grants.exchange(
          client,
          resource,
          { ...proof, redirect: proof.redirect + "/other" },
          next,
        ),
        Grants.exchange(
          client,
          resource,
          { ...proof, challenge: "elsewhere" },
          next,
        ),
      ])
        expect(yield* attempt).toBeUndefined();
      const issued = yield* Effect.all(
        [
          Grants.exchange(client, resource, proof, next),
          Grants.exchange(client, resource, proof, next),
        ],
        { concurrency: "unbounded" },
      );
      expect(issued.filter(Boolean)).toHaveLength(1);
      expect(yield* Grants.find(next, resource + "/other")).toBeUndefined();
      expect(yield* Grants.find(next, resource)).toMatchObject({
        userId: owner,
        environmentId: local,
        scopes: ["webhooks:read"],
      });
      expect((yield* Grants.list(stranger)).connected).toEqual([]);
      expect((yield* Grants.list(owner)).connected).toHaveLength(1);
      yield* Grants.revoke({ userId: stranger, grantId: "grant" });
      yield* Grants.revoke({ clientId: "other", digest: next.refresh });
      expect(yield* Grants.find(next, resource)).toBeDefined();
      yield* Grants.revoke({ userId: owner, grantId: "grant" });
      expect(yield* Grants.find(next, resource)).toBeUndefined();
      expect(
        yield* Grants.exchange(client, resource, next, next),
      ).toBeUndefined();
    }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);

it.effect("reusing an old refresh token ends the entire family", () =>
  Effect.gen(function* () {
    const next = yield* prepare;
    yield* Grants.exchange(client, resource, proof, next);
    const rotated = { ...next, access: "new-access", refresh: "new-refresh" };
    expect(
      yield* Grants.exchange(client, resource, next, rotated),
    ).toBeDefined();
    expect(yield* Grants.find(next, resource)).toBeUndefined();
    expect(yield* Grants.find(rotated, resource)).toBeDefined();
    expect(
      yield* Grants.exchange(client, resource, next, rotated),
    ).toBeUndefined();
    expect(yield* Grants.find(rotated, resource)).toBeUndefined();
    expect(
      yield* Grants.exchange(client, resource, rotated, next),
    ).toBeUndefined();
  }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);

it.effect(
  "access expires before the grant, signing out cancels refresh and approval",
  () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      const next = yield* prepare;
      yield* Grants.exchange(client, resource, proof, next);
      yield* TestClock.adjust("15 minutes");
      expect(yield* Grants.find(next, resource)).toBeUndefined();
      expect(yield* Grants.find({ id: "grant" }, resource)).toBeDefined();
      const rotated = {
        ...next,
        access: "new-access",
        refresh: "new-refresh",
        accessExpiresAt: next.accessExpiresAt + 900_000,
      };
      expect(
        yield* Grants.exchange(client, resource, next, rotated),
      ).toBeDefined();
      yield* db.delete(session);
      expect(yield* Grants.find({ id: "grant" }, resource)).toBeUndefined();
      expect(yield* Grants.find(rotated, resource)).toBeUndefined();
      expect(
        yield* Grants.exchange(client, resource, rotated, next),
      ).toBeUndefined();
    }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);

it.effect("authorization codes expire at two minutes", () =>
  Effect.gen(function* () {
    const next = yield* prepare;
    yield* TestClock.adjust("2 minutes");
    expect(
      yield* Grants.exchange(client, resource, proof, next),
    ).toBeUndefined();
  }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);

it.effect(
  "the grant's absolute deadline stops refresh even with a live session",
  () =>
    Effect.gen(function* () {
      const next = yield* prepare;
      yield* Grants.exchange(client, resource, proof, next);
      yield* TestClock.adjust("1 hour");
      expect(
        yield* Grants.exchange(client, resource, next, next),
      ).toBeUndefined();
      expect(yield* Grants.find({ id: "grant" }, resource)).toBeUndefined();
    }).pipe(Effect.provide(TestDatabaseWithSignIn), Effect.orDie),
);
