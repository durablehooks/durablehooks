/** A review remains single use if the Worker dies before it records an
 * outcome. A later request can inspect it but cannot claim it again. */
import { expect } from "bun:test";
import { local } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { member, session } from "../src/authTables.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as Operations from "../src/McpOperations.ts";
import { environments, mcpGrants } from "../src/schema.ts";
import { signInSystem, TestDatabaseWithSignIn } from "./support.ts";

it.effect(
  "reviews expire, cannot switch grants and never reopen on a lost result",
  () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      yield* db.insert(environments).values({
        id: local,
        name: "App",
        slug: "app",
        workspaceId: "ws",
        createdAt: 0,
      });
      const grant = {
        id: "grant",
        userId: "member",
        environmentId: local,
        clientName: "Editor",
      };
      yield* signInSystem.user({
        id: grant.userId,
        email: "member@example.test",
        at: 0,
      });
      yield* signInSystem.organization({ id: "ws", name: "Acme", at: 0 });
      const membership = {
        organizationId: "ws",
        userId: grant.userId,
        role: "member",
        at: 0,
      };
      yield* signInSystem.member(membership);
      yield* signInSystem.session({
        id: "browser",
        userId: grant.userId,
        at: 0,
      });
      yield* db.insert(mcpGrants).values({
        ...grant,
        sessionId: "browser",
        clientId: "app",
        scopes: '["webhooks:read","tests:custom"]',
        resource: "https://example.test/mcp",
        redirect: "https://client.test",
        challenge: "S256",
        codeExpiresAt: 120000,
        expiresAt: 3600000,
        access: "digest",
      });
      for (const id of ["one", "two", "three", "revoked"])
        yield* Operations.record(grant, id, "test_custom", "encrypted");
      expect(yield* Operations.claim("one", "other", true)).toBe(false);
      expect(yield* Operations.claim("one", "grant", true)).toBe(true);
      expect(yield* Operations.claim("one", "grant", true)).toBe(false);
      expect(yield* Operations.find("one")).toMatchObject({
        state: "executing",
        sealed: null,
      });
      expect(yield* Operations.claim("two", "grant", false)).toBe(true);
      expect(yield* Operations.claim("two", "grant", true)).toBe(false);
      // Authorization can change between previewing and claiming, including
      // during another connection's browser POST.
      yield* db.delete(member);
      expect(yield* Operations.claim("revoked", "grant", true)).toBe(false);
      yield* signInSystem.member(membership);
      yield* db.delete(session);
      expect(yield* Operations.claim("revoked", "grant", true)).toBe(false);
      yield* signInSystem.session({
        id: "browser",
        userId: grant.userId,
        at: 0,
      });
      yield* TestClock.adjust("10 minutes");
      expect(yield* Operations.claim("three", "grant", true)).toBe(false);
      yield* Operations.record(grant, "late", "test_custom", "encrypted");
      yield* db.delete(mcpGrants);
      expect(yield* Operations.claim("late", "grant", true)).toBe(false);
    }).pipe(Effect.provide(TestDatabaseWithSignIn)),
);
