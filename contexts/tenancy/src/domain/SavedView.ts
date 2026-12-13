/**
 * A saved view: a name a person gave to one of an environment's lists as
 * they had narrowed it, so they can open it again from the dashboard's
 * sidebar. It is the list (`screen`) and what its address said
 * (`search`: its filters, its search, its columns), never a page of it
 * or the request open beside it, which are where the person was, not
 * what they were looking for.
 *
 * A view is one person's, in one environment (`owner`): nobody else in
 * the workspace sees it, and it does not follow them to another
 * environment. With sign-in off there are no people, and the stack's one
 * developer is `local`. An API key has no views: they belong to people.
 *
 * What a search may hold is known for each screen (`searchKeys`), so a
 * view is never a store for anything else, and it is small: at most a few
 * keys, each a value no longer than a search may be. The values are kept
 * as the address had them; the dashboard reads them as its routes read an
 * address, so one it no longer understands is left out when it is opened,
 * as an old link's would be.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Result, Schema } from "effect";
import { UserId } from "./UserId.ts";

const prefixed = PrefixedId.prefix("view");

export const SavedViewId = prefixed.schema.pipe(Schema.brand("SavedViewId"));
export type SavedViewId = typeof SavedViewId.Type;

export const generate = prefixed.generate(SavedViewId);

/**
 * Whose a view is: a person's user identifier, or `local`, the one
 * developer of a stack with sign-in off.
 */
export const SavedViewOwner = Schema.NonEmptyString.pipe(
  Schema.brand("SavedViewOwner"),
);
export type SavedViewOwner = typeof SavedViewOwner.Type;

/** The owner of every view on a stack with sign-in off. */
export const localOwner = SavedViewOwner.make("local");

/** A person's views as their owner. */
export const ownerOf = (userId: UserId): SavedViewOwner =>
  SavedViewOwner.make(userId);

/** The lists a view can be of. */
export const SavedViewScreen = Schema.Literals(["requests", "deliveries"]);
export type SavedViewScreen = typeof SavedViewScreen.Type;

/**
 * What each list's address may say that a view keeps: everything that
 * narrows it or changes what it shows, and not the page (`before`) or
 * the request open beside it (`request`).
 */
export const searchKeys: Readonly<
  Record<SavedViewScreen, ReadonlyArray<string>>
> = {
  requests: [
    "source",
    "origin",
    "deliveries",
    "verification",
    "since",
    "columns",
    "q",
  ],
  deliveries: ["direction", "status", "destination", "since"],
};

/** The longest value a view keeps: as long as a search may be. */
export const maxValueLength = 500;

/** The most characters a view's name may have, once trimmed. */
export const maxNameLength = 60;

/** How many views one person may have in one environment. */
export const maxPerEnvironment = 50;

/** What a view's address said: each key of its screen's, as text. */
export const SavedViewSearch = Schema.Record(Schema.String, Schema.String);
export type SavedViewSearch = typeof SavedViewSearch.Type;

export class SavedView extends Schema.Class<SavedView>(
  "@durablehooks/tenancy/SavedView",
)({
  id: SavedViewId,
  environmentId: EnvironmentId,
  /** Not sent to anyone but the owner, who knows it is theirs. */
  owner: SavedViewOwner,
  /** As the person gave it, trimmed: 1 to 60 characters. */
  name: Schema.String,
  screen: SavedViewScreen,
  search: SavedViewSearch,
  createdAt: Schema.DateTimeUtc,
  /** When it was last renamed or saved again. */
  updatedAt: Schema.DateTimeUtc,
}) {}

/** A name or a search a view cannot have, and why. */
export class InvalidSavedView extends Schema.TaggedError<InvalidSavedView>()(
  "InvalidSavedView",
  {
    field: Schema.Literals(["name", "search"]),
    message: Schema.String,
  },
) {}

/** The person has as many views in this environment as they may. */
export class TooManySavedViews extends Schema.TaggedError<TooManySavedViews>()(
  "TooManySavedViews",
  { max: Schema.Number, message: Schema.String },
) {}

/**
 * There is no such view of the caller's in this environment, which is
 * also how another person's is answered.
 */
export class SavedViewNotFound extends Schema.TaggedError<SavedViewNotFound>()(
  "SavedViewNotFound",
  { id: Schema.String },
) {}

/** A name as a view keeps it: trimmed, 1 to 60 characters. */
export const readName = (
  name: string,
): Result.Result<string, InvalidSavedView> => {
  const trimmed = name.trim();
  if (trimmed === "") {
    return Result.fail(
      new InvalidSavedView({ field: "name", message: "Give the view a name." }),
    );
  }
  // Characters as a person counts them, not UTF-16 units.
  if ([...trimmed].length > maxNameLength) {
    return Result.fail(
      new InvalidSavedView({
        field: "name",
        message: `A view's name is at most ${maxNameLength} characters.`,
      }),
    );
  }
  return Result.succeed(trimmed);
};

/**
 * A search as a view of this screen keeps it: only its screen's keys,
 * each with a value that says something and is not too long. An empty
 * value is left out, as an address leaves it out.
 */
export const readSearch = (
  screen: SavedViewScreen,
  search: Readonly<Record<string, string>>,
): Result.Result<SavedViewSearch, InvalidSavedView> => {
  const known = searchKeys[screen];
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(search)) {
    if (!known.includes(key)) {
      return Result.fail(
        new InvalidSavedView({
          field: "search",
          message: `A view of ${screen} cannot keep "${key.slice(0, 40)}". It keeps ${known.join(", ")}.`,
        }),
      );
    }
    if (value.length > maxValueLength) {
      return Result.fail(
        new InvalidSavedView({
          field: "search",
          message: `"${key}" is longer than a view keeps: at most ${maxValueLength} characters.`,
        }),
      );
    }
    if (value !== "") {
      kept[key] = value;
    }
  }
  return Result.succeed(kept);
};
