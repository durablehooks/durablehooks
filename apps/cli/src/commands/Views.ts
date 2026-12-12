/** Saved dashboard filters are personal to the signed-in member. */
import { SavedViewsGroup } from "@durablehooks/api/Api";
import {
  SavedViewId,
  SavedViewScreen,
} from "@durablehooks/tenancy/domain/SavedView";
import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  sessionEnded,
  answerOf,
  client,
  environment,
  show,
} from "../Dh.ts";
import { pretty, problem } from "../CommandResult.ts";

const { endpoints } = SavedViewsGroup;
const search = Flag.String("search").pipe(
  Flag.withDescription("Dashboard query string, e.g. status=failed"),
  Flag.optional,
);
const viewId = Argument.String("view").pipe(Argument.withSchema(SavedViewId));
const list = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const api = yield* client;
    const result = yield* api.savedViews
      .list({ params: { environmentId: yield* environment } })
      .pipe(sessionEnded);
    yield* show(answerOf(endpoints.list), result, pretty);
  }),
).pipe(Command.withDescription("List your saved filters"));
const filters = (s: string) => Object.fromEntries(new URLSearchParams(s));
const create = Command.make(
  "create",
  {
    screen: Argument.Literals("screen", SavedViewScreen.literals),
    name: Argument.String("name"),
    search,
  },
  Effect.fn(function* ({ screen, name, search }) {
    const api = yield* client;
    const environmentId = yield* environment;
    const result = yield* api.savedViews
      .create({
        params: { environmentId },
        payload: {
          screen,
          name,
          search: filters(Option.getOrElse(search, () => "")),
        },
      })
      .pipe(sessionEnded);
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.create), result, pretty);
  }),
).pipe(Command.withDescription("Save a request or delivery filter"));
const update = Command.make(
  "update",
  { viewId, name: Flag.String("name").pipe(Flag.optional), search },
  Effect.fn(function* ({ viewId, name, search }) {
    if (Option.isNone(name) && Option.isNone(search))
      return yield* problem("Supply --name or --search.");
    const api = yield* client;
    const environmentId = yield* environment;
    const result = yield* api.savedViews
      .update({
        params: { environmentId, viewId },
        payload: {
          name: Option.getOrUndefined(name),
          search: Option.getOrUndefined(Option.map(search, filters)),
        },
      })
      .pipe(sessionEnded);
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.update), result, pretty);
  }),
).pipe(Command.withDescription("Rename a view or replace its filters"));
const remove = Command.make(
  "remove",
  { viewId },
  Effect.fn(function* ({ viewId }) {
    const api = yield* client;
    const environmentId = yield* environment;
    yield* api.savedViews
      .remove({ params: { environmentId, viewId } })
      .pipe(sessionEnded);
    yield* actedOnEnvironment(environmentId);
    yield* show(
      Schema.Struct({ removed: SavedViewId }),
      { removed: viewId },
      () => "View removed.",
    );
  }),
).pipe(Command.withDescription("Remove your saved view"));
export const views = Command.make("views").pipe(
  Command.withDescription("Manage personal saved filters"),
  Command.withSubcommands([list, create, update, remove]),
);
