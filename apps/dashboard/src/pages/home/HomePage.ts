/**
 * Where the dashboard opens: it finds the environment to show and goes
 * there. A stack with sign-in off has one, the local environment. A person
 * has the first environment of their first workspace, and one who has
 * nowhere to work yet is given a workspace, "Personal", with an
 * environment, "production", as `dh login` gives them.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Icons from "../../components/Icons.ts";
import { Viewer } from "../../domain/Viewer.ts";
import { ListPlaces } from "../../queries/ListPlaces.ts";
import { PlacesTag } from "../../queries/tags.ts";
import { AppRoute } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const personal = DisplayName.make("Personal");
const production = DisplayName.make("production");

export const HomePageMessage = UiSchema.TaggedEnum({
  ChangedPlaces: {},
  SucceededSetUp: { environmentId: EnvironmentId.EnvironmentId },
  FailedSetUp: { message: Schema.String },
});

/** Makes somewhere to work for an account that has nowhere yet. */
export class SetUpFirstEnvironment extends Command.Service<SetUpFirstEnvironment>()(
  "places/SetUpFirstEnvironment",
  {
    args: {
      /** The workspace to put it in. A new one, "Personal", when absent. */
      workspaceId: Schema.optional(Schema.String),
    },
    success: HomePageMessage,
    mode: "queue",
    invalidates: () => [PlacesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId }) =>
        Effect.gen(function* () {
          const workspaces = yield* api.workspaces.list();
          const workspace =
            workspaces.find((each) => each.id === workspaceId) ??
            workspaces[0] ??
            (yield* api.workspaces.create({ payload: { name: personal } }));
          const environment = yield* api.environments.create({
            params: { workspaceId: workspace.id },
            payload: { name: production },
          });
          return environment.id;
        }).pipe(
          Effect.match({
            onSuccess: (environmentId) =>
              HomePageMessage.SucceededSetUp({ environmentId }),
            onFailure: (error) =>
              HomePageMessage.FailedSetUp({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

const open = (environmentId: EnvironmentId.EnvironmentId) =>
  Router.replace(
    AppRoute,
    AppRoute.Overview({ params: { environmentId } }),
  ).pipe(Command.asNoop);

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  props: Schema.Struct({ viewer: Viewer }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: HomePageMessage,
  restore: false,
  queries: {
    places: {
      query: ListPlaces,
      args: ({ props }) => (props.viewer._tag === "SignedIn" ? {} : undefined),
      onChange: () => HomePageMessage.ChangedPlaces(),
    },
  },
}).make({
  init: ($) =>
    $.props.viewer._tag === "Local"
      ? $.set({ error: null }).run(open(EnvironmentId.local))
      : { error: null },
  update: {
    ChangedPlaces: ($) => {
      const { places } = $.queries;
      if (!AsyncResult.isSuccess(places) || places.waiting) {
        return $.model;
      }
      for (const place of places.value) {
        const [first] = place.environments;
        if (first !== undefined) {
          return $.run(open(first.id));
        }
      }
      return $.run(
        SetUpFirstEnvironment.make({
          workspaceId: places.value[0]?.workspace.id,
        }),
      );
    },
    SucceededSetUp: ($, { environmentId }) => $.run(open(environmentId)),
    FailedSetUp: ($, { message }) => $.evolve({ error: message }),
  },
  head: () => [Head.title("Opening")],
  view: (h, model) => {
    const failure =
      model.error ??
      (AsyncResult.isFailure(h.queries.places)
        ? "Your workspaces could not be loaded. Reload the page to try again."
        : null);
    return h.main
      .class("signin")
      .children(
        h.div
          .class("box")
          .children(
            h.div.class("mark").children(Icons.Hook(h, 22)),
            failure === null
              ? h.p
                  .attr("aria-busy", "true")
                  .children("Opening your environment…")
              : [
                  h.h1.children("The dashboard could not open"),
                  h.p.attr("role", "alert").children(failure),
                ],
          ),
      );
  },
});

export const HomePage = HomePageNoDeps.pipe(
  Component.provide([ListPlaces.layer, SetUpFirstEnvironment.layer]),
);
