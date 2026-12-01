/**
 * The port to where saved views are kept (the control database). Every
 * method that touches one view names the environment and the owner
 * beside its identifier, and changes nothing unless all three match, so a
 * person can never reach another's view by guessing its identifier.
 *
 * Each method is one write, with no read before it: the store has no
 * transaction across two statements. So the limit is kept by the insert
 * itself (`add` inserts only while the owner has fewer than `max` in the
 * environment), and a change gives the view as it was stored, or nothing
 * when there was none.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type {
  SavedView,
  SavedViewId,
  SavedViewOwner,
  SavedViewSearch,
} from "../domain/SavedView.ts";

/** Which view: its identifier, in its environment, of its owner. */
export interface SavedViewKey {
  readonly environmentId: EnvironmentId;
  readonly owner: SavedViewOwner;
  readonly id: SavedViewId;
}

export class SavedViewRepository extends Context.Service<
  SavedViewRepository,
  {
    /** The owner's views in the environment, oldest first. */
    readonly list: (
      environmentId: EnvironmentId,
      owner: SavedViewOwner,
    ) => Effect.Effect<ReadonlyArray<SavedView>, PersistenceError>;

    /**
     * Stores the view, unless its owner already has `max` in its
     * environment. Says whether it was stored.
     */
    readonly add: (
      view: SavedView,
      max: number,
    ) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Gives the view a new name, a new search, or both, as of `at`. The
     * view as it is stored afterwards, or `None` if there is no such view.
     */
    readonly update: (
      key: SavedViewKey,
      changes: {
        readonly name?: string | undefined;
        readonly search?: SavedViewSearch | undefined;
      },
      at: DateTime.Utc,
    ) => Effect.Effect<Option.Option<SavedView>, PersistenceError>;

    /** Removes the view. Says whether there was one to remove. */
    readonly remove: (
      key: SavedViewKey,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Removes every view in an environment, of every owner. */
    readonly removeByEnvironment: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/SavedViewRepository") {}
