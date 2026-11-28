/**
 * Everything that shows one environment: the bar across the top that says
 * which workspace and environment this is and switches between them, the
 * tabs, and under them the screen the address names.
 *
 * A stack with sign-in off has one environment and no accounts, so there
 * the bar names it and offers nothing to switch to.
 */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, Router, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Icons from "../components/Icons.ts";
import { Dot, failureOf, Loading, Problem } from "../components/Parts.ts";
import * as Format from "../domain/Format.ts";
import { Viewer } from "../domain/Viewer.ts";
import { GetActivity } from "../queries/GetActivity.ts";
import { find, ListPlaces } from "../queries/ListPlaces.ts";
import { SessionTag } from "../queries/tags.ts";
import { AppRoute, EnvironmentRoute, href } from "../routes.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { SignIn } from "../services/SignIn.ts";
import { ConnectionsPage } from "./connections/ConnectionsPage.ts";
import { DeliveriesPage } from "./deliveries/DeliveriesPage.ts";
import { OverviewPage } from "./overview/OverviewPage.ts";
import { RequestPage } from "./requests/RequestPage.ts";
import { RequestsPage } from "./requests/RequestsPage.ts";
import { SettingsPage } from "./settings/SettingsPage.ts";

export const EnvironmentPageMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  FailedSignOut: {},
  SubmittedFind: { text: Schema.String },
  SucceededFind: { requestId: RequestId },
  FailedFind: { message: Schema.String },
});

export class SignOut extends Command.Service<SignOut>()("session/SignOut", {
  success: Schema.Union([EnvironmentPageMessage, Component.Noop]),
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => EnvironmentPageMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

const isRequestId = Schema.is(RequestId);
const isDeliveryId = Schema.is(DeliveryId);

/**
 * Finds the request an identifier leads to: itself for a request's, and
 * the request it was made for, for a delivery's.
 */
export class FindRequest extends Command.Service<FindRequest>()(
  "requests/FindRequest",
  {
    args: { environmentId: EnvironmentId.EnvironmentId, text: Schema.String },
    success: EnvironmentPageMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      const missing = (what: string) =>
        EnvironmentPageMessage.FailedFind({
          message: `No ${what} with that identifier in this environment.`,
        });
      return ({ environmentId, text }) => {
        const id = text.trim();
        if (isRequestId(id)) {
          return api.requests
            .get({ params: { environmentId, requestId: id } })
            .pipe(
              Effect.match({
                onSuccess: (request) =>
                  EnvironmentPageMessage.SucceededFind({
                    requestId: request.id,
                  }),
                onFailure: (error) =>
                  Failure.from(error).reason === "not-found"
                    ? missing("request")
                    : EnvironmentPageMessage.FailedFind({
                        message: Failure.from(error).message,
                      }),
              }),
            );
        }
        if (isDeliveryId(id)) {
          return api.deliveries
            .get({ params: { environmentId, deliveryId: id } })
            .pipe(
              Effect.match({
                onSuccess: ({ delivery }) =>
                  EnvironmentPageMessage.SucceededFind({
                    requestId: delivery.requestId,
                  }),
                onFailure: (error) =>
                  Failure.from(error).reason === "not-found"
                    ? missing("delivery")
                    : EnvironmentPageMessage.FailedFind({
                        message: Failure.from(error).message,
                      }),
              }),
            );
        }
        return Effect.succeed(
          EnvironmentPageMessage.FailedFind({
            message:
              "Paste a request's identifier (req_…) or a delivery's (dlv_…).",
          }),
        );
      };
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

const tabs = [
  ["Overview", "Overview"],
  ["Requests", "Requests"],
  ["Deliveries", "Deliveries"],
  ["Connections", "Connections"],
  ["Settings", "Settings"],
] as const;

/** The tab a route is under: a request's own page is under Requests. */
const tabOf = (route: EnvironmentRoute): (typeof tabs)[number][0] =>
  route._tag === "Request" ? "Requests" : route._tag;

export const EnvironmentPageNoDeps = Html.component({
  name: "EnvironmentPage",
  props: Schema.Struct({
    route: EnvironmentRoute,
    viewer: Viewer,
    now: Schema.DateTimeUtc,
    /** Where the ingest Worker is served, when the page was told. */
    ingestOrigin: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ findError: Schema.NullOr(Schema.String) }),
  message: EnvironmentPageMessage,
  restore: false,
  queries: {
    places: {
      query: ListPlaces,
      args: ({ props }) => (props.viewer._tag === "SignedIn" ? {} : undefined),
    },
    // For the count of failures beside the Deliveries tab.
    day: {
      query: GetActivity,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: "24h" as const,
      }),
    },
  },
}).make({
  init: () => ({ findError: null }),
  update: {
    ClickedSignOut: ($) => $.run(SignOut.make()),
    FailedSignOut: ($) => $.model,
    SubmittedFind: ($, { text }) =>
      text.trim() === ""
        ? $.evolve({ findError: null })
        : $.evolve({ findError: null }).run(
            FindRequest.make({
              environmentId: $.props.route.params.environmentId,
              text,
            }),
          ),
    SucceededFind: ($, { requestId }) =>
      $.evolve({ findError: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Request({
            params: {
              environmentId: $.props.route.params.environmentId,
              requestId,
            },
          }),
        ).pipe(Command.asNoop),
      ),
    FailedFind: ($, { message }) => $.evolve({ findError: message }),
  },
  view: (h, model) => {
    const { route, viewer, now, ingestOrigin } = h.props;
    const { environmentId } = route.params;
    const local = viewer._tag !== "SignedIn";
    const places = AsyncResult.isSuccess(h.queries.places)
      ? h.queries.places.value
      : [];
    const here = local ? undefined : find(places, environmentId);
    const failed = AsyncResult.isSuccess(h.queries.day)
      ? h.queries.day.value.failed
      : 0;
    // A menu is a new element at each address, so it is closed again once
    // one of its links has been followed.
    const at = href(route);

    // What a sender posts to: the environment's slug when it has one, and
    // on a stack with sign-in off, `local` or the identifier itself.
    const address = local
      ? environmentId === EnvironmentId.local
        ? "local"
        : environmentId
      : (here?.environment.slug ?? environmentId);
    const ingest = `${ingestOrigin ?? ""}/in/${address}`;

    const menu = (
      id: string,
      label: string,
      children: View.Input<typeof EnvironmentPageMessage.Type>,
    ) =>
      h.div
        .key(`${id}:${at}`)
        .class("menu", id)
        .attrs({ id, popover: "auto", role: "menu", "aria-label": label })
        .children(children);

    const switcher = (
      id: string,
      label: string,
      content: View.Input<typeof EnvironmentPageMessage.Type>,
    ) =>
      h.button
        .class("switch", `anchor-${id}`)
        .attrs({
          type: "button",
          popovertarget: id,
          "aria-haspopup": "menu",
          "aria-label": label,
        })
        .children(content, Icons.Chevrons(h));

    const overview = (id: EnvironmentId.EnvironmentId) =>
      href(AppRoute.Overview({ params: { environmentId: id } }));

    const bar = h.div.class("topbar").children(
      h.a
        .class("mark")
        .attrs({ href: overview(environmentId), "aria-label": "Overview" })
        .children(Icons.Hook(h)),
      h.span.class("slash").attr("aria-hidden", "true").children("/"),
      here !== undefined && [
        switcher("workspaces", `Workspace: ${here.place.workspace.name}`, [
          h.span.class("avatar").attr("aria-hidden", "true"),
          here.place.workspace.name,
        ]),
        menu(
          "workspaces",
          "Workspaces",
          places.map((place) => {
            const [first] = place.environments;
            return first === undefined
              ? h.span
                  .key(place.workspace.id)
                  .class("menuitem muted")
                  .children(place.workspace.name, " (no environments)")
              : h.a
                  .key(place.workspace.id)
                  .attrs({ role: "menuitem", href: overview(first.id) })
                  .children(
                    h.span.class("avatar").attr("aria-hidden", "true"),
                    place.workspace.name,
                  );
          }),
        ),
        h.span.class("slash").attr("aria-hidden", "true").children("/"),
        switcher("environments", `Environment: ${here.environment.name}`, [
          Dot(h, "delivered"),
          here.environment.name,
        ]),
        menu("environments", "Environments", [
          h.h6.children("Hosted"),
          ...here.place.environments.map((environment) =>
            h.a
              .key(environment.id)
              .attrs({
                role: "menuitem",
                href: overview(environment.id),
                "aria-current":
                  environment.id === environmentId ? "true" : undefined,
              })
              .children(
                Dot(h, "delivered"),
                environment.name,
                h.span.class("spacer"),
                h.span.class("faint mono").children(environment.slug),
              ),
          ),
          h.hr,
          h.a
            .attrs({
              role: "menuitem",
              href: href(
                AppRoute.Settings({
                  params: { environmentId },
                  search: { section: "environments" },
                }),
              ),
            })
            .children(Icons.Plus(h), "New environment"),
        ]),
      ],
      local &&
        h.span
          .class("switch static")
          .children(
            Dot(h, "pending"),
            "local",
            h.span.class("tag").children("Sign-in off"),
          ),
      h.span.class("spacer"),
      h.form
        .class("search")
        .attr("role", "search")
        .on("submit", ({ entries }) =>
          EnvironmentPageMessage.SubmittedFind({
            text: entries.find(([name]) => name === "id")?.[1] ?? "",
          }),
        )
        .children(
          Icons.Search(h),
          h.input.attrs({
            name: "id",
            type: "search",
            placeholder: "Find a request by identifier",
            "aria-label": "Find a request by identifier",
            autocomplete: "off",
            spellcheck: "false",
          }),
        ),
      h.a
        .class("toplink")
        .attrs({
          href: "https://github.com/durablehooks/durablehooks#readme",
          target: "_blank",
          rel: "noreferrer",
        })
        .children("Docs"),
      viewer._tag === "SignedIn" && [
        h.button
          .class("avatar round initials anchor-account")
          .attrs({
            type: "button",
            popovertarget: "account",
            "aria-haspopup": "menu",
            "aria-label": `Account: ${viewer.person.email}`,
          })
          .children(Format.initials(viewer.person.name)),
        menu("account", "Account", [
          h.div
            .class("who")
            .children(
              h.div.children(
                h.div.class("strong").children(viewer.person.name),
                h.div.class("muted small").children(viewer.person.email),
              ),
            ),
          h.hr,
          h.button
            .attrs({ type: "button", role: "menuitem" })
            .on("click", EnvironmentPageMessage.ClickedSignOut())
            .children("Sign out"),
        ]),
      ],
    );

    const nav = h.nav
      .class("tabs")
      .attr("aria-label", "Environment")
      .children(
        tabs.map(([tag, label]) =>
          h.a
            .key(tag)
            .attrs({
              href: href(AppRoute[tag]({ params: { environmentId } })),
              "aria-current": tabOf(route) === tag ? "page" : undefined,
            })
            .children(
              label,
              tag === "Deliveries" &&
                failed > 0 &&
                h.span
                  .class("count")
                  .children(`${Format.compact(failed)} failed`),
            ),
        ),
      );

    const screen = () => {
      // Keyed by the address without its search, so another request or tab
      // is a fresh screen and a new filter updates the one that is there.
      const key = AppRoute.printPath(route);
      switch (route._tag) {
        case "Overview":
          return OverviewPage(h, { key, props: { route, now, ingest } });
        case "Requests":
          return RequestsPage(h, { key, props: { route, now } });
        case "Request":
          return RequestPage(h, { key, props: { route, ingest } });
        case "Deliveries":
          return DeliveriesPage(h, { key, props: { route, now } });
        case "Connections":
          return ConnectionsPage(h, {
            key,
            props: { route, now, ingest, local },
          });
        case "Settings":
          return SettingsPage(h, {
            key,
            props: {
              route,
              now,
              ingest,
              place:
                here === undefined
                  ? null
                  : {
                      workspace: here.place.workspace,
                      environment: here.environment,
                      environments: here.place.environments,
                    },
            },
          });
      }
    };

    return h.div.class("app").children(
      h.header
        .class("chrome")
        .children(
          bar,
          model.findError !== null &&
            h.p
              .class("finderror")
              .attr("role", "alert")
              .children(model.findError),
          nav,
        ),
      h.main.children(
        local
          ? screen()
          : AsyncResult.match(h.queries.places, {
              onInitial: () => h.div.class("page").children(Loading(h)),
              onFailure: (failed) =>
                h.div.class("page").children(Problem(h, failureOf(failed))),
              onSuccess: () =>
                here === undefined
                  ? h.div.class("page").children(
                      h.div
                        .class("state")
                        .attr("role", "alert")
                        .children(
                          h.strong.children("No such environment"),
                          h.p.children(
                            "It does not exist, or you do not have access to it.",
                          ),
                          h.a
                            .class("btn")
                            .attr("href", href(AppRoute.Home()))
                            .children("Open your environment"),
                        ),
                    )
                  : screen(),
            }),
      ),
    );
  },
});

export const EnvironmentPage = EnvironmentPageNoDeps.pipe(
  Component.provide([
    ListPlaces.layer,
    GetActivity.layer,
    SignOut.layer,
    FindRequest.layer,
  ]),
);
