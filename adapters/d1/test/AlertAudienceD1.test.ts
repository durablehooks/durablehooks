/**
 * Who an environment's alerts are mailed to, read from the directory: its
 * workspace's members whose addresses are confirmed, a local environment's
 * own member alone, nothing for an environment the directory does not
 * have, and with sign-in off the identifier and nobody.
 */
import { describe, expect } from "bun:test";
import { Audience } from "@durablehooks/alerts/application/Audience";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Effect, Layer, Option } from "effect";
import * as AlertAudienceD1 from "../src/AlertAudienceD1.ts";
import { ControlDatabase } from "../src/ControlDatabase.ts";
import { signInSystem, TestDatabaseWithSignIn } from "./support.ts";

const shared = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M00001");
const own = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M00002");
const missing = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M00003");

const directory = Effect.gen(function* () {
  yield* signInSystem.organization({ id: "ws_1", name: "Acme", at: 0 });
  for (const [id, confirmed] of [
    ["ada", true],
    ["bo", true],
    ["cy", false],
  ] as const) {
    yield* signInSystem.user({
      id,
      email: `${id}@example.test`,
      at: 0,
      confirmed,
    });
    yield* signInSystem.member({
      organizationId: "ws_1",
      userId: id,
      role: "member",
      at: 0,
    });
  }
  const db = yield* ControlDatabase;
  yield* db
    .run(
      sql`INSERT INTO environments (id, workspace_id, slug, name, created_at) VALUES (${shared}, 'ws_1', 'prod-1', 'production', 0)`,
    )
    .pipe(Effect.orDie);
  yield* db
    .run(
      sql`INSERT INTO environments (id, workspace_id, slug, name, created_at, local_to) VALUES (${own}, 'ws_1', 'local-1', 'local', 0, 'bo')`,
    )
    .pipe(Effect.orDie);
});

const audienceOf = (id: EnvironmentId) =>
  Effect.flatMap(Effect.service(Audience), (audience) => audience.of(id));

describe("AlertAudienceD1", () => {
  it.effect("mails the workspace's confirmed members", () =>
    Effect.gen(function* () {
      yield* directory;
      const found = yield* audienceOf(shared);
      expect(found).toEqual(
        Option.some({
          environment: "production",
          workspace: "Acme",
          members: ["ada@example.test", "bo@example.test"],
        }),
      );
      expect(yield* audienceOf(own)).toEqual(
        Option.some({
          environment: "local",
          workspace: "Acme",
          members: ["bo@example.test"],
        }),
      );
      expect(yield* audienceOf(missing)).toEqual(Option.none());
    }).pipe(
      Effect.provide(
        AlertAudienceD1.layerFor(true).pipe(
          Layer.provideMerge(TestDatabaseWithSignIn),
        ),
      ),
    ),
  );

  it.effect(
    "with sign-in off, names the environment by its identifier and mails nobody",
    () =>
      Effect.gen(function* () {
        expect(yield* audienceOf(shared)).toEqual(
          Option.some({ environment: shared, workspace: null, members: [] }),
        );
      }).pipe(Effect.provide(AlertAudienceD1.unlisted)),
  );
});
