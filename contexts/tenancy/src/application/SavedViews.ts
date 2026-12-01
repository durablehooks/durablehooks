/**
 * The use cases for saved views: list the caller's own in an environment,
 * save one, rename it or save it again with another search, and remove
 * it. Whose views they are is `Access`'s to say (`toOwnViews`): a person
 * reaches only their own, the developer of a stack with sign-in off has
 * theirs as `local`, and a key is refused.
 *
 * A view of another person's, or of another environment, is answered as
 * one that does not exist (`SavedViewNotFound`): the repository matches
 * the identifier, the environment and the owner together.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Principal } from "../domain/Principal.ts";
import * as SavedView from "../domain/SavedView.ts";
import { Access, type Forbidden } from "./Access.ts";
import { SavedViewRepository } from "./SavedViewRepository.ts";

/** A new view, as the caller asks for it. */
export interface NewSavedView {
  readonly name: string;
  readonly screen: SavedView.SavedViewScreen;
  readonly search: Readonly<Record<string, string>>;
}

/** What may change of a view: its name, its search, or both. */
export interface SavedViewChanges {
  readonly name?: string | undefined;
  readonly search?: Readonly<Record<string, string>> | undefined;
}

export class SavedViews extends Context.Service<
  SavedViews,
  {
    /** The caller's own views in the environment, oldest first. */
    readonly list: (
      principal: Principal,
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      ReadonlyArray<SavedView.SavedView>,
      Forbidden | PersistenceError
    >;

    /** Saves a view, unless the caller has as many as they may. */
    readonly create: (
      principal: Principal,
      environmentId: EnvironmentId,
      input: NewSavedView,
    ) => Effect.Effect<
      SavedView.SavedView,
      | SavedView.InvalidSavedView
      | SavedView.TooManySavedViews
      | Forbidden
      | PersistenceError
    >;

    /**
     * Renames a view, saves it again with another search of its screen,
     * or both. Its screen never changes.
     */
    readonly update: (
      principal: Principal,
      environmentId: EnvironmentId,
      id: SavedView.SavedViewId,
      changes: SavedViewChanges,
    ) => Effect.Effect<
      SavedView.SavedView,
      | SavedView.InvalidSavedView
      | SavedView.SavedViewNotFound
      | Forbidden
      | PersistenceError
    >;

    /** Removes a view. */
    readonly remove: (
      principal: Principal,
      environmentId: EnvironmentId,
      id: SavedView.SavedViewId,
    ) => Effect.Effect<
      void,
      SavedView.SavedViewNotFound | Forbidden | PersistenceError
    >;
  }
>()("@durablehooks/tenancy/application/SavedViews") {
  static readonly layer = Layer.effect(
    SavedViews,
    Effect.gen(function* () {
      const access = yield* Access;
      const views = yield* SavedViewRepository;
      const random = yield* SecureRandom.SecureRandom;

      const list = Effect.fn("SavedViews.list")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
      ) {
        const owner = yield* access.toOwnViews(principal, environmentId);
        return yield* views.list(environmentId, owner);
      });

      const create = Effect.fn("SavedViews.create")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
        input: NewSavedView,
      ) {
        const owner = yield* access.toOwnViews(principal, environmentId);
        const name = yield* Effect.fromResult(SavedView.readName(input.name));
        const search = yield* Effect.fromResult(
          SavedView.readSearch(input.screen, input.search),
        );
        const at = yield* DateTime.now;
        const view = new SavedView.SavedView({
          id: yield* SavedView.generate.pipe(
            Effect.provideService(SecureRandom.SecureRandom, random),
          ),
          environmentId,
          owner,
          name,
          screen: input.screen,
          search,
          createdAt: at,
          updatedAt: at,
        });
        const stored = yield* views.add(view, SavedView.maxPerEnvironment);
        if (!stored) {
          return yield* new SavedView.TooManySavedViews({
            max: SavedView.maxPerEnvironment,
            message: `You have ${SavedView.maxPerEnvironment} saved views in this environment, which is as many as you may. Remove one to save another.`,
          });
        }
        return view;
      });

      const update = Effect.fn("SavedViews.update")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
        id: SavedView.SavedViewId,
        changes: SavedViewChanges,
      ) {
        const owner = yield* access.toOwnViews(principal, environmentId);
        const key = { environmentId, owner, id };
        const name =
          changes.name === undefined
            ? undefined
            : yield* Effect.fromResult(SavedView.readName(changes.name));
        // The search is read as its screen's, which only the stored view
        // knows: one of the caller's views of this environment, or none.
        let search: SavedView.SavedViewSearch | undefined;
        if (changes.search !== undefined) {
          const found = (yield* views.list(environmentId, owner)).find(
            (view) => view.id === id,
          );
          if (found === undefined) {
            return yield* new SavedView.SavedViewNotFound({ id });
          }
          search = yield* Effect.fromResult(
            SavedView.readSearch(found.screen, changes.search),
          );
        }
        const updated = yield* views.update(
          key,
          { name, search },
          yield* DateTime.now,
        );
        return yield* Option.match(updated, {
          onNone: () => Effect.fail(new SavedView.SavedViewNotFound({ id })),
          onSome: Effect.succeed,
        });
      });

      const remove = Effect.fn("SavedViews.remove")(function* (
        principal: Principal,
        environmentId: EnvironmentId,
        id: SavedView.SavedViewId,
      ) {
        const owner = yield* access.toOwnViews(principal, environmentId);
        if (!(yield* views.remove({ environmentId, owner, id }))) {
          return yield* new SavedView.SavedViewNotFound({ id });
        }
      });

      return SavedViews.of({ list, create, update, remove });
    }),
  );
}
