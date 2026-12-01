/**
 * `SavedViewRepository` on the control database (`saved_views`).
 *
 * Every method is one statement, as D1 needs. A view is saved by an
 * insert that reads, in the same statement, how many its owner has in the
 * environment, and inserts nothing once they have the most they may: two
 * saves at once cannot both pass the limit, since SQLite runs each
 * statement whole. A change or a removal names the identifier, the
 * environment and the owner together, so nobody reaches another person's
 * view by its identifier.
 *
 * The search is stored as a JSON object of strings and read back through
 * its Schema; one that does not decode is a broken invariant, since only
 * this module writes it.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import {
  type SavedViewKey,
  SavedViewRepository,
} from "@durablehooks/tenancy/application/SavedViewRepository";
import {
  SavedView,
  SavedViewId,
  SavedViewOwner,
  SavedViewScreen,
  SavedViewSearch,
  type SavedViewSearch as Search,
} from "@durablehooks/tenancy/domain/SavedView";
import { and, asc, eq, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { savedViews } from "./schema.ts";

const Row = Schema.Struct({
  id: SavedViewId,
  environmentId: EnvironmentId,
  owner: SavedViewOwner,
  name: Schema.String,
  screen: SavedViewScreen,
  search: Schema.fromJsonString(SavedViewSearch),
  createdAt: Schema.DateTimeUtcFromMillis,
  updatedAt: Schema.DateTimeUtcFromMillis,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toViews = (rows: ReadonlyArray<unknown>) =>
  decodeRows(rows).pipe(
    Effect.map((decoded) => decoded.map((row) => new SavedView(row))),
    Effect.orDie,
  );

const encodeSearch = (search: Search): string => JSON.stringify(search);

/** The one view the key names, and no other person's or environment's. */
const matching = (key: SavedViewKey) =>
  and(
    eq(savedViews.id, key.id),
    eq(savedViews.environmentId, key.environmentId),
    eq(savedViews.owner, key.owner),
  );

export const layer = Layer.effect(
  SavedViewRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const list = Effect.fn("SavedViewRepository.list")(function* (
      environmentId: EnvironmentId,
      owner: SavedViewOwner,
    ) {
      const rows = yield* db
        .select()
        .from(savedViews)
        .where(
          and(
            eq(savedViews.environmentId, environmentId),
            eq(savedViews.owner, owner),
          ),
        )
        .orderBy(asc(savedViews.id));
      return yield* toViews(rows);
    }, failAs("SavedViewRepository.list"));

    const add = Effect.fn("SavedViewRepository.add")(function* (
      view: SavedView,
      max: number,
    ) {
      const rows = yield* db.all(
        sql`INSERT INTO ${savedViews} ("id", "environment_id", "owner", "name", "screen", "search", "created_at", "updated_at")
          SELECT ${view.id}, ${view.environmentId}, ${view.owner}, ${view.name}, ${view.screen}, ${encodeSearch(view.search)}, ${DateTime.toEpochMillis(view.createdAt)}, ${DateTime.toEpochMillis(view.updatedAt)}
          WHERE (SELECT count(*) FROM ${savedViews} WHERE "environment_id" = ${view.environmentId} AND "owner" = ${view.owner}) < ${max}
          RETURNING "id"`,
      );
      return rows.length > 0;
    }, failAs("SavedViewRepository.add"));

    const update = Effect.fn("SavedViewRepository.update")(function* (
      key: SavedViewKey,
      changes: {
        readonly name?: string | undefined;
        readonly search?: Search | undefined;
      },
      at: DateTime.Utc,
    ) {
      const rows = yield* db
        .update(savedViews)
        .set({
          ...(changes.name === undefined ? {} : { name: changes.name }),
          ...(changes.search === undefined
            ? {}
            : { search: encodeSearch(changes.search) }),
          updatedAt: DateTime.toEpochMillis(at),
        })
        .where(matching(key))
        .returning();
      return Option.fromNullishOr((yield* toViews(rows))[0]);
    }, failAs("SavedViewRepository.update"));

    const remove = Effect.fn("SavedViewRepository.remove")(function* (
      key: SavedViewKey,
    ) {
      const rows = yield* db
        .delete(savedViews)
        .where(matching(key))
        .returning({ id: savedViews.id });
      return rows.length > 0;
    }, failAs("SavedViewRepository.remove"));

    const removeByEnvironment = Effect.fn(
      "SavedViewRepository.removeByEnvironment",
    )(function* (environmentId: EnvironmentId) {
      yield* db
        .delete(savedViews)
        .where(eq(savedViews.environmentId, environmentId));
    }, failAs("SavedViewRepository.removeByEnvironment"));

    return SavedViewRepository.of({
      list,
      add,
      update,
      remove,
      removeByEnvironment,
    });
  }),
);
