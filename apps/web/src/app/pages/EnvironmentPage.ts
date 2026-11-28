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
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Command, Component, Router, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Menu } from "@effect/ui-kit";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";
import { MarkIcon, markVariants } from "#ui/logo";
import {
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuLinkItem,
  MenuPopup,
  MenuPositioner,
  MenuSeparator,
  MenuTrigger,
} from "#ui/menu";
import { TabNav, TabNavLink } from "#ui/nav";
import { Page } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot } from "#ui/status";
import { failureOf, Problem } from "../components/Parts.ts";
import * as Format from "#lib/format";
import { Viewer } from "../domain/Viewer.ts";
import { CountDeliveries } from "../queries/CountDeliveries.ts";
import { GetAddresses } from "../queries/GetAddresses.ts";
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

/** The menus of the top bar. One is open at a time, or none. */
const BarMenu = Schema.Literals(["workspaces", "environments", "account"]);
type BarMenu = typeof BarMenu.Type;

export const EnvironmentPageMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: { menu: BarMenu },
  RequestedCloseMenu: { menu: BarMenu },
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
  }),
  model: Schema.Struct({
    findError: Schema.NullOr(Schema.String),
    menu: Schema.NullOr(BarMenu),
  }),
  message: EnvironmentPageMessage,
  restore: false,
  queries: {
    // Where ingest is served, which begins every address shown here.
    addresses: { query: GetAddresses, args: () => ({}) },
    places: {
      query: ListPlaces,
      args: ({ props }) => (props.viewer._tag === "SignedIn" ? {} : undefined),
    },
    // For the count beside the Deliveries tab: those failed now, which a
    // replay that delivers them takes away. Not a window's failures.
    failed: {
      query: CountDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "failed" as const,
        since: "all" as const,
      }),
    },
  },
}).make({
  init: () => ({ findError: null, menu: null }),
  update: {
    RequestedOpenMenu: ($, { menu }) => $.evolve({ menu }),
    // A menu that asks to close after another has opened is already closed.
    RequestedCloseMenu: ($, { menu }) =>
      $.model.menu === menu ? $.evolve({ menu: null }) : $.model,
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
    const { route, viewer, now } = h.props;
    const { environmentId } = route.params;
    const local = viewer._tag !== "SignedIn";
    const places = AsyncResult.isSuccess(h.queries.places)
      ? h.queries.places.value
      : [];
    const here = local ? undefined : find(places, environmentId);
    const failed = AsyncResult.isSuccess(h.queries.failed)
      ? h.queries.failed.value
      : undefined;
    // What a sender posts to: the environment's slug when it has one, and
    // on a stack with sign-in off, `local` or the identifier itself.
    const address = local
      ? environmentId === EnvironmentId.local
        ? "local"
        : environmentId
      : (here?.environment.slug ?? environmentId);
    // An API that could not say where ingest is leaves the path alone.
    const origin = AsyncResult.isSuccess(h.queries.addresses)
      ? h.queries.addresses.value.ingest
      : "";
    const ingest = `${origin}/in/${address}`;

    type Message = typeof EnvironmentPageMessage.Type;

    const overview = (id: EnvironmentId.EnvironmentId) =>
      href(AppRoute.Overview({ params: { environmentId: id } }));

    const slash = () =>
      h.span
        .attr("aria-hidden", "true")
        .class(cn("text-lg font-light text-input"))
        .children("/");

    /** A square of colour that stands for a workspace. */
    const workspaceAvatar = () =>
      h.span
        .attr("aria-hidden", "true")
        .class(
          cn(
            "size-5 shrink-0 rounded-sm bg-linear-to-br from-outbound-from to-outbound-to",
          ),
        );

    /** One of the bar's menus: its button, and the popup the button opens. */
    const barMenu = (
      name: BarMenu,
      options: {
        readonly label: string;
        readonly items: ReadonlyArray<{
          readonly value: string;
          readonly label: string;
          readonly disabled?: boolean;
        }>;
        readonly align: "start" | "end";
        readonly trigger: (
          menu: Parameters<typeof MenuTrigger<Message>>[1],
        ) => View.Input<Message>;
        readonly popup: (
          menu: Parameters<typeof MenuItem<Message>>[1] &
            Parameters<typeof MenuLinkItem<Message>>[1] &
            Parameters<typeof MenuGroup<Message>>[1] &
            Parameters<typeof MenuLabel<Message>>[1] &
            Parameters<typeof MenuSeparator<Message>>[1],
        ) => View.Input<Message>;
        readonly onPicked?: (value: string) => Message | undefined;
      },
    ) =>
      Menu(h, {
        key: name,
        props: {
          open: model.menu === name,
          items: options.items,
          align: options.align,
          sideOffset: 6,
          // The page stays as it is behind an open menu.
          modal: false,
        },
        onEmit: {
          RequestedOpen: () =>
            EnvironmentPageMessage.RequestedOpenMenu({ menu: name }),
          RequestedClose: () =>
            EnvironmentPageMessage.RequestedCloseMenu({ menu: name }),
          Picked: ({ value }) => options.onPicked?.(value),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div
            .attr("data-menu", name)
            .children(
              options.trigger(menu),
              MenuPositioner(h, menu).children(
                MenuPopup(h, menu, { class: "min-w-64" })
                  .attr("aria-label", options.label)
                  .children(options.popup(menu)),
              ),
            ),
      });

    const switcher = "h-7.5 gap-2 px-2 font-medium";

    const bar = h.div
      .class(
        cn("flex h-13 items-center gap-2.5 px-5 max-sm:gap-1.5 max-sm:px-4"),
      )
      .children(
        // On a phone the bar opens with the workspace: the mark and the
        // slash after it make room for the two names.
        h.a
          .class(markVariants({ class: "max-sm:hidden" }))
          .attrs({ href: overview(environmentId), "aria-label": "Overview" })
          .children(MarkIcon(h)),
        slash().class(cn("max-sm:hidden")),
        here !== undefined && [
          barMenu("workspaces", {
            label: "Workspaces",
            align: "start",
            items: places.map((place) => ({
              value: place.workspace.id,
              label: place.workspace.name,
              disabled: place.environments.length === 0,
            })),
            trigger: (menu) =>
              MenuTrigger(h, menu, { variant: "ghost", class: switcher })
                .attr("aria-label", `Workspace: ${here.place.workspace.name}`)
                .children(
                  workspaceAvatar(),
                  h.span
                    .class(cn("max-w-40 truncate max-sm:max-w-20"))
                    .children(here.place.workspace.name),
                  Icons.Chevrons(h),
                ),
            popup: (menu) =>
              places.map((place) => {
                const [first] = place.environments;
                return first === undefined
                  ? MenuItem(h, menu, { value: place.workspace.id })
                      .key(place.workspace.id)
                      .children(
                        workspaceAvatar(),
                        place.workspace.name,
                        h.span
                          .class(
                            cn("ml-auto pl-4 text-xs text-faint-foreground"),
                          )
                          .children("No environments"),
                      )
                  : MenuLinkItem(h, menu, {
                      value: place.workspace.id,
                      href: overview(first.id),
                      class: cn(
                        place.workspace.id === here.place.workspace.id &&
                          "font-medium",
                      ),
                    })
                      .key(place.workspace.id)
                      .children(workspaceAvatar(), place.workspace.name);
              }),
          }),
          slash(),
          barMenu("environments", {
            label: "Environments",
            align: "start",
            items: [
              ...here.place.environments.map((environment) => ({
                value: environment.id,
                label: environment.name,
              })),
              { value: "new", label: "New environment" },
            ],
            trigger: (menu) =>
              MenuTrigger(h, menu, { variant: "ghost", class: switcher })
                .attr("aria-label", `Environment: ${here.environment.name}`)
                .children(
                  Dot(h, {
                    tone:
                      here.environment.suspendedAt === null
                        ? "success"
                        : "warning",
                  }),
                  h.span
                    .class(cn("max-w-40 truncate max-sm:max-w-20"))
                    .children(here.environment.name),
                  Icons.Chevrons(h),
                ),
            popup: (menu) => [
              MenuGroup(h, menu, { group: "hosted" }).children(
                MenuLabel(h, menu, { group: "hosted" }).children("Hosted"),
                here.place.environments.map((environment) =>
                  MenuLinkItem(h, menu, {
                    value: environment.id,
                    href: overview(environment.id),
                    class: cn(
                      environment.id === environmentId && "font-medium",
                    ),
                  })
                    .key(environment.id)
                    .attr(
                      "aria-current",
                      environment.id === environmentId ? "true" : undefined,
                    )
                    .children(
                      Dot(h, {
                        tone:
                          environment.suspendedAt === null
                            ? "success"
                            : "warning",
                      }),
                      environment.name,
                      Code(h, {
                        class: "ml-auto pl-4 text-faint-foreground",
                      }).children(environment.slug),
                    ),
                ),
              ),
              MenuSeparator(h, menu),
              MenuLinkItem(h, menu, {
                value: "new",
                href: href(
                  AppRoute.Settings({
                    params: { environmentId },
                    search: { section: "environments" },
                  }),
                ),
              }).children(Icons.Plus(h), "New environment"),
            ],
          }),
        ],
        local &&
          h.span
            .class(cn("flex items-center gap-2 px-2 font-medium"))
            .children(
              Dot(h, { tone: "warning" }),
              "local",
              Badge(h).children("Sign-in off"),
            ),
        h.span.class(cn("flex-1")),
        h.form
          .class(cn("w-60 max-md:hidden"))
          .attr("role", "search")
          .on("submit", ({ entries }) =>
            EnvironmentPageMessage.SubmittedFind({
              text: entries.find(([name]) => name === "id")?.[1] ?? "",
            }),
          )
          .children(
            InputGroup(h, { class: "h-7.5 shadow-none" }).children(
              InputIcon(h).children(Icons.Search(h)),
              h.input
                .class(
                  cn(
                    "min-w-0 px-2 outline-none placeholder:text-faint-foreground",
                  ),
                )
                .attrs({
                  name: "id",
                  type: "search",
                  placeholder: "Find a request by identifier",
                  "aria-label": "Find a request by identifier",
                  autocomplete: "off",
                  spellcheck: "false",
                }),
            ),
          ),
        h.a
          .class(
            cn(
              "text-muted-foreground no-underline transition-colors duration-150 hover:text-foreground max-md:hidden",
            ),
          )
          .attrs({
            href: "/docs",
            target: "_blank",
            rel: "noreferrer",
          })
          .children("Docs"),
        viewer._tag === "SignedIn" &&
          barMenu("account", {
            label: "Account",
            align: "end",
            items: [{ value: "sign-out", label: "Sign out" }],
            onPicked: (value) =>
              value === "sign-out"
                ? EnvironmentPageMessage.ClickedSignOut()
                : undefined,
            trigger: (menu) =>
              menu
                .trigger({
                  element: h.button.class(
                    cn(
                      "grid size-6.5 shrink-0 place-items-center rounded-full bg-linear-to-br from-inbound-from to-inbound-to",
                      "text-2xs font-semibold tracking-wide text-spectrum-foreground",
                    ),
                  ),
                })
                .attr("aria-label", `Account: ${viewer.person.email}`)
                .children(Format.initials(viewer.person.name)),
            popup: (menu) => [
              h.div
                .class(cn("px-2 py-1.5"))
                .children(
                  h.div.class(cn("font-medium")).children(viewer.person.name),
                  h.div
                    .class(cn("text-xs text-muted-foreground"))
                    .children(viewer.person.email),
                ),
              MenuSeparator(h, menu),
              MenuItem(h, menu, { value: "sign-out" }).children("Sign out"),
            ],
          }),
      );

    const nav = TabNav(h, { label: "Environment" }).children(
      tabs.map(([tag, label]) =>
        TabNavLink(h, {
          href: href(AppRoute[tag]({ params: { environmentId } })),
          current: tabOf(route) === tag,
        })
          .key(tag)
          .children(
            label,
            ...(tag === "Deliveries" && failed !== undefined && failed.count > 0
              ? [
                  // A space of its own, so the tab is read "Deliveries 3
                  // failed".
                  " ",
                  Badge(h, { variant: "count" }).children(
                    `${Format.capped(failed)} failed`,
                  ),
                ]
              : []),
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
          return RequestPage(h, { key, props: { route, now, ingest } });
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

    /**
     * Said above every screen of an environment an operator suspended: what
     * it means for the person, and who to ask. Nothing on the screens
     * under it changes: what the environment holds can still be read.
     */
    const suspended = (environment: Environment) =>
      environment.suspendedAt !== null &&
      Page(h, { class: "pb-0 max-md:pb-0" }).children(
        Banner(h, { variant: "warning", class: "mb-0 items-start" })
          .attr("role", "status")
          .attr("data-slot", "suspended-banner")
          .children(
            Dot(h, { tone: "warning", class: "mt-1.5" }),
            h.div
              .class(cn("min-w-0 flex-1"))
              .children(
                h.strong
                  .class(cn("font-medium"))
                  .children("This environment is suspended"),
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(
                    "It is not receiving webhooks or sending deliveries. What it already holds can still be read. Contact support to have it resumed.",
                  ),
              ),
          ),
      );

    return h.div.class(cn("min-h-screen bg-background")).children(
      h.header.children(
        bar,
        model.findError !== null &&
          h.p
            .class(cn("px-5 pb-2 text-right text-xs text-destructive"))
            .attr("role", "alert")
            .children(model.findError),
        nav,
      ),
      h.main.children(
        // Every screen shows an address to post to: it waits for the API
        // to say where ingest is, so none is shown without its host.
        AsyncResult.isInitial(h.queries.addresses)
          ? Page(h).children(Loading(h))
          : local
            ? screen()
            : AsyncResult.match(h.queries.places, {
                onInitial: () => Page(h).children(Loading(h)),
                onFailure: (failed) =>
                  Page(h).children(Problem(h, failureOf(failed))),
                onSuccess: () =>
                  here === undefined
                    ? Page(h).children(
                        State(h, {
                          alert: true,
                          title: "No such environment",
                          text: "It does not exist, or you do not have access to it.",
                          action: h.a
                            .class(
                              buttonVariants({
                                variant: "outline",
                                size: "sm",
                              }),
                            )
                            .attr("href", href(AppRoute.Home()))
                            .children("Open your environment"),
                        }),
                      )
                    : [suspended(here.environment), screen()],
              }),
      ),
    );
  },
});

export const EnvironmentPage = EnvironmentPageNoDeps.pipe(
  Component.provide([
    GetAddresses.layer,
    ListPlaces.layer,
    CountDeliveries.layer,
    SignOut.layer,
    FindRequest.layer,
  ]),
);
