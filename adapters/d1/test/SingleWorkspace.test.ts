/** A listed address is not evidence of ownership before confirmation. */
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import * as SingleWorkspace from "../src/SingleWorkspace.ts";
import { authTables, signInSystem, TestDatabaseWithSignIn } from "./support.ts";

it.effect(
  "only a verified mailbox can be checked against the operator list",
  () =>
    Effect.gen(function* () {
      const db = yield* ControlDatabase;
      const id = UserId.make("owner");
      const email = "owner@example.test";
      yield* signInSystem.user({ id, email, at: 0 });
      expect(yield* SingleWorkspace.verifiedEmail(db, id)).toEqual(
        Option.none(),
      );
      yield* signInSystem.confirm(id);
      expect(yield* SingleWorkspace.verifiedEmail(db, id)).toEqual(
        Option.some(email),
      );
    }).pipe(Effect.provide(TestDatabaseWithSignIn)),
);

// Execute each D1 batch as one SQLite transaction, with the same tables
// as the sign-in plugin. A second batch would leave the first committed.
test("a failed owner insert releases the only slug for a retry", async () => {
  const db = new Database(":memory:");
  try {
    for (const sql of authTables) db.run(sql);
    const at = "2026-12-12T00:00:00.000Z";
    db.run(
      "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
      ["owner", "Owner", "owner@example.test", 1, at, at],
    );
    const binding = {
      prepare: (sql: string) => ({
        bind:
          (...values: string[]) =>
          () =>
            db.run(sql, values),
      }),
      batch: async (statements: (() => unknown)[]) =>
        db.transaction(() => {
          for (const run of statements) run();
        })(),
    };
    const create = (slug: string) =>
      SingleWorkspace.insert(
        binding,
        { slug, name: "Team", userId: "owner" },
        at,
      );
    db.run(
      "CREATE TRIGGER refuse BEFORE INSERT ON member BEGIN SELECT RAISE(ABORT,'owner write failed'); END",
    );
    await expect(create("first")).rejects.toThrow("owner write failed");
    expect(db.query("SELECT id FROM organization").all()).toEqual([]);
    db.run("DROP TRIGGER refuse");
    await create("retry");
    await expect(create("second")).rejects.toThrow("UNIQUE");
    expect(
      db.query("SELECT organizationId,userId,role FROM member").all(),
    ).toEqual([{ organizationId: "retry", userId: "owner", role: "owner" }]);
  } finally {
    db.close();
  }
});
