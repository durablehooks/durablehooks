/**
 * Where the dashboard opens: it finds the environment to show and goes
 * there. A stack with sign-in off has one, the local environment. A person
 * has the first environment of their first workspace, and one who has
 * nowhere to work yet is given a workspace, "Personal", with an
 * environment, "production", as `dh login` gives them.
 *
 * Which screen of it opens depends on whether it has received anything:
 * one that has not opens Get started, one that has the Overview. It reads
 * the environment's newest request to know (`target` is the environment
 * found, the Model's until the page leaves); a read that fails opens the
 * Overview, as before there was Get started.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import {
  Centered,
  CenteredMark,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { Viewer } from "../../domain/Viewer.ts";
import { ListPlaces } from "../../queries/ListPlaces.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { PlacesTag } from "../../queries/tags.ts";
import { AppRoute } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const personal = DisplayName.make("Personal");
const production = DisplayName.make("production");

export const HomePageMessage = UiSchema.TaggedEnum({
  ChangedPlaces: {},
  /** The newest request of the environment found has been read. */
  ChangedFirst: {},
  SucceededSetUp: { environmentId: EnvironmentId.EnvironmentId },
  FailedSetUp: { message: Schema.String },
});

/**
 * Makes somewhere to work for an account that has nowhere yet. It looks
 * again before it makes anything, since the list it was started from may
 * be old by now: another tab, or `dh login`, may have made the place
 * already, and a second "production" is not what anyone asked for.
 */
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
          const [existing] = yield* api.environments.list({
            params: { workspaceId: workspace.id },
          });
          if (existing !== undefined) {
            return existing.id;
          }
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

/** Opens the environment: Get started while it has received nothing. */
const open = (environmentId: EnvironmentId.EnvironmentId, received: boolean) =>
  Router.replace(
    AppRoute,
    received
      ? AppRoute.Overview({ params: { environmentId } })
      : AppRoute.Setup({ params: { environmentId } }),
  ).pipe(Command.asNoop);

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  props: Schema.Struct({ viewer: Viewer }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /**
     * Whether somewhere to work is being made. The list of places changes
     * while it is (the set-up reads it again when it is done), and a
     * change seen then must not start a second set-up.
     */
    settingUp: Schema.Boolean,
    /** The environment to open, once found: its newest request is read. */
    target: Schema.NullOr(EnvironmentId.EnvironmentId),
  }),
  message: HomePageMessage,
  restore: false,
  queries: {
    places: {
      query: ListPlaces,
      args: ({ props }) => (props.viewer._tag === "SignedIn" ? {} : undefined),
      onChange: () => HomePageMessage.ChangedPlaces(),
    },
    // Whether the environment found has received anything.
    first: {
      query: ListRequests,
      args: ({ model }) =>
        model.target === null
          ? undefined
          : { environmentId: model.target, since: "all" as const, limit: 1 },
      onChange: () => HomePageMessage.ChangedFirst(),
    },
  },
}).make({
  init: ($) => ({
    error: null,
    settingUp: false,
    target: $.props.viewer._tag === "Local" ? EnvironmentId.local : null,
  }),
  update: {
    ChangedPlaces: ($) => {
      const { places } = $.queries;
      if (
        $.model.settingUp ||
        $.model.target !== null ||
        !AsyncResult.isSuccess(places) ||
        places.waiting
      ) {
        return $.model;
      }
      for (const place of places.value) {
        const [first] = place.environments;
        if (first !== undefined) {
          return $.evolve({ target: first.id });
        }
      }
      return $.evolve({ settingUp: true }).run(
        SetUpFirstEnvironment.make({
          workspaceId: places.value[0]?.workspace.id,
        }),
      );
    },
    SucceededSetUp: ($, { environmentId }) =>
      $.evolve({ settingUp: false, target: environmentId }),
    ChangedFirst: ($) => {
      const { first } = $.queries;
      const target = $.model.target;
      if (target === null || AsyncResult.isInitial(first) || first.waiting) {
        return $.model;
      }
      // A read that failed opens the Overview, which says why.
      return $.run(
        open(
          target,
          !AsyncResult.isSuccess(first) || first.value.items.length > 0,
        ),
      );
    },
    FailedSetUp: ($, { message }) =>
      $.evolve({ error: message, settingUp: false }),
  },
  head: () => [Head.title("Opening")],
  view: (h, model) => {
    const failure =
      model.error ??
      (AsyncResult.isFailure(h.queries.places)
        ? "Your workspaces could not be loaded. Reload the page to try again."
        : null);
    return Centered(h).children(
      CenteredMark(h),
      failure === null
        ? h.p
            .attr("aria-busy", "true")
            .class(cn("text-muted-foreground"))
            .children("Opening your environment…")
        : [
            CenteredTitle(h).children("The dashboard could not open"),
            CenteredText(h).attr("role", "alert").children(failure),
          ],
    );
  },
});

export const HomePage = HomePageNoDeps.pipe(
  Component.provide([
    ListPlaces.layer,
    ListRequests.layer,
    SetUpFirstEnvironment.layer,
  ]),
);
