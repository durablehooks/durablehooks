/** `EnvironmentRepository` on the control database. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { EnvironmentRepository } from "@durablehooks/tenancy/application/EnvironmentRepository";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  DisplayName,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { asc, eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { environments } from "./schema.ts";

const Row = Schema.Struct({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtcFromMillis,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toEnvironments = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row) => new Environment(row)),
  );

export const layer = Layer.effect(
  EnvironmentRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const add = Effect.fn("EnvironmentRepository.add")(function* (
      environment: Environment,
    ) {
      yield* db.insert(environments).values({
        id: environment.id,
        workspaceId: environment.workspaceId,
        slug: environment.slug,
        name: environment.name,
        createdAt: DateTime.toEpochMillis(environment.createdAt),
      });
    }, failAs("EnvironmentRepository.add"));

    const findById = Effect.fn("EnvironmentRepository.findById")(function* (
      id: EnvironmentId,
    ) {
      const rows = yield* db
        .select()
        .from(environments)
        .where(eq(environments.id, id))
        .limit(1);
      return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
    }, failAs("EnvironmentRepository.findById"));

    const findBySlug = Effect.fn("EnvironmentRepository.findBySlug")(function* (
      slug: EnvironmentSlug,
    ) {
      const rows = yield* db
        .select()
        .from(environments)
        .where(eq(environments.slug, slug))
        .limit(1);
      return Option.fromNullishOr((yield* toEnvironments(rows))[0]);
    }, failAs("EnvironmentRepository.findBySlug"));

    const listByWorkspace = Effect.fn("EnvironmentRepository.listByWorkspace")(
      function* (workspaceId: WorkspaceId) {
        const rows = yield* db
          .select()
          .from(environments)
          .where(eq(environments.workspaceId, workspaceId))
          .orderBy(asc(environments.id));
        return yield* toEnvironments(rows);
      },
      failAs("EnvironmentRepository.listByWorkspace"),
    );

    return EnvironmentRepository.of({
      add,
      findById,
      findBySlug,
      listByWorkspace,
    });
  }),
);
