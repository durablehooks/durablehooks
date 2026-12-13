/**
 * The frame around an environment's screens: the bar across the top of the
 * window and the sidebar under it (`#ui/sidebar`). The bar starts with the
 * mark, then which workspace and which environment this is, one after the
 * other as a path, each a menu to switch it; then the search and, at its
 * end, what the page passes as `status` (the screen's "Live"). The sidebar
 * holds the screens, which the page passes in (`nav` and `settings`, since
 * it knows the route and the counts), Docs, and the account menu at the
 * foot. The search takes
 * a request's or a delivery's identifier, which opens that request beside
 * the Activity list, and anything else as a search of bodies and headers,
 * which opens Activity with it (`q`). ⌘K, or Ctrl+K, puts focus in it from
 * anywhere: the one shortcut that works wherever focus is, since it is
 * never typing. Over Activity (`requests`) the bar has no search: that
 * screen's own does the same, with what else narrows the list beside it,
 * and ⌘K is that screen's, so there is one search field on the page.
 *
 * The mark and the switchers open an environment on its webhooks, where
 * the dashboard opens one (`HomePage`); the Overview is in the sidebar.
 * The screen itself is the page's too (`content`). It
 * keeps which menu is open, what the find box last said to itself, and
 * whether the folded sidebar is open on a narrow window, so the screens
 * hold none of that.
 *
 * A keyboard's first stop is "Skip to content", out of sight until it is
 * focused: it puts focus on the screen (`main`), past the bar and the
 * sidebar, as the site's pages do. It is a button, not a link to `#main`,
 * so the Router never sees a change of address. Docs, which opens in a
 * tab of its own, says so to a screen reader and with an icon.
 *
 * Below `md` the bar wraps: the mark, the switchers and a menu button on
 * its first line, then the machine's status and the search each on a line
 * of their own, and the sidebar opens under it from the menu button. It is
 * open for the address it was opened at (`navOpenAt`), so following any
 * link closes it, with no message.
 *
 * The environment menu groups environments as the mockup does: "Hosted",
 * and "Linked from a machine" for those a machine has run `dh listen`
 * against, each with the machine's name and whether it is online now
 * (`domain/Linked.ts`). It asks the presence of the environment shown, and
 * while the menu is open of the others a machine has linked, and of no
 * other: asking wakes an environment's object.
 *
 * Under "Linked from a machine" the person's own local environment comes
 * first, always (`domain/Local.ts`): whether or not it has been made, and
 * whether or not a machine has ever connected. Picking it before it exists
 * makes it (`OpenLocal`) and opens it, on Get started. Other members'
 * local environments follow, named with their owner's name (never an
 * address: the members are read for it), then the shared environments a
 * machine has linked.
 *
 * After the switchers, the bar of a local environment says how its machine
 * stands, on every screen: its name and "online", when it last connected,
 * or "not connected". The words are read out when they change, and they
 * change as soon as presence is read again, which the environment's
 * watcher asks for the moment a machine connects or leaves.
 *
 * A stack with sign-in off has one environment and no accounts, so there
 * the bar names it (sign-in off on hover) and offers nothing to switch
 * to, and says after it how its machine stands once one has connected:
 * it is the local environment, but the stack reaches localhost itself, so
 * a machine never connected is no news on every screen.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Router, UiSchema, type View } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { Menu } from "@effect/ui-kit";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Avatar, avatarVariants } from "#ui/avatar";
import { Badge } from "#ui/badge";
import { Code, Kbd } from "#ui/code";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";
import { MarkIcon, markVariants } from "#ui/logo";
import {
  Shell,
  ShellBar,
  shellBarRow,
  ShellBarSlash,
  ShellBarSpacer,
  ShellBody,
  ShellMain,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarItem,
  SidebarNav,
  SidebarToggle,
  sidebarToggleRef,
} from "#ui/sidebar";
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
import { Dot, type Tone } from "#ui/status";
import { field } from "../domain/Form.ts";
import * as Format from "#lib/format";
import * as Identifier from "../domain/Identifier.ts";
import * as Linked from "../domain/Linked.ts";
import * as Local from "../domain/Local.ts";
import { Viewer } from "../domain/Viewer.ts";
import { GetPresence } from "../queries/GetPresence.ts";
import { ListMembers } from "../queries/ListMembers.ts";
import { find, Place } from "../queries/ListPlaces.ts";
import { PlacesTag, SessionTag } from "../queries/tags.ts";
import { AppRoute, href } from "../routes.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { SignIn } from "../services/SignIn.ts";

/**
 * An environment's dot: amber while an operator has it suspended, and
 * hollow while the machine it is linked from is not online, or, for a
 * local environment, while no machine ever has been.
 */
const environmentTone = (
  environment: Environment,
  link: Linked.Link | undefined,
): Tone =>
  environment.suspendedAt !== null
    ? "warning"
    : link !== undefined
      ? link.online
        ? "success"
        : "none"
      : environment.localTo !== null
        ? "none"
        : "success";

/** The menu's value for the person's own local environment before it is made. */
const newLocal = "local:new";

/** The menus of the frame. One is open at a time, or none. */
const ShellMenu = Schema.Literals(["workspaces", "environments", "account"]);
type ShellMenu = typeof ShellMenu.Type;

export const EnvironmentShellMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: { menu: ShellMenu },
  RequestedCloseMenu: { menu: ShellMenu },
  ClickedSignOut: {},
  FailedSignOut: {},
  SubmittedFind: { text: Schema.String },
  /** ⌘K or Ctrl+K, from anywhere. */
  PressedSearch: {},
  SucceededFind: { requestId: RequestId },
  FailedFind: { message: Schema.String },
  /** Picked their own local environment, which is not made yet. */
  PickedNewLocal: {},
  OpenedLocal: { environmentId: EnvironmentId.EnvironmentId },
  FailedOpenLocal: { message: Schema.String },
  /** Pressed the folded sidebar's menu button, on a narrow window. */
  ClickedSidebarToggle: {},
  /** Pressed Escape while the folded sidebar was open. */
  PressedCloseSidebar: {},
  /** Pressed "Skip to content", the first stop for a keyboard. */
  PressedSkipToContent: {},
});
type EnvironmentShellMessage = typeof EnvironmentShellMessage.Type;

export class SignOut extends Command.Service<SignOut>()("session/SignOut", {
  success: Schema.Union([EnvironmentShellMessage, Component.Noop]),
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => EnvironmentShellMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

/**
 * The request an identifier leads to: itself for a request's, and the
 * request it was made for, for a delivery's. Fails with what to say when
 * it leads nowhere. The Activity screen's search finds one the same way.
 */
export const requestOf = (
  api: Context.Service.Shape<typeof DashboardApi>,
  environmentId: EnvironmentId.EnvironmentId,
  id: Identifier.Identifier,
): Effect.Effect<RequestId, string> => {
  const lookup: Effect.Effect<RequestId, unknown> = Identifier.isRequestId(id)
    ? Effect.map(
        api.requests.get({ params: { environmentId, requestId: id } }),
        (request) => request.id,
      )
    : Effect.map(
        api.deliveries.get({
          params: { environmentId, deliveryId: id },
        }),
        ({ delivery }) => delivery.requestId,
      );
  return Effect.mapError(lookup, (error) => {
    const failure = Failure.from(error);
    return failure.reason === "not-found"
      ? Identifier.missing(id)
      : failure.message;
  });
};

/** Finds the request an identifier leads to (`requestOf`). */
export class FindRequest extends Command.Service<FindRequest>()(
  "requests/FindRequest",
  {
    args: {
      environmentId: EnvironmentId.EnvironmentId,
      id: Identifier.Identifier,
    },
    success: EnvironmentShellMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, id }) =>
        requestOf(api, environmentId, id).pipe(
          Effect.match({
            onSuccess: (requestId) =>
              EnvironmentShellMessage.SucceededFind({ requestId }),
            onFailure: (message) =>
              EnvironmentShellMessage.FailedFind({ message }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Opens the person's own local environment in a workspace, making it the
 * first time. Asked twice (a double click, two tabs), it answers the same
 * one. It answers once the list of environments has been read again, so
 * the page it opens finds the new one there.
 */
export class OpenLocal extends Command.Service<OpenLocal>()(
  "places/OpenLocal",
  {
    args: { workspaceId: WorkspaceId },
    success: EnvironmentShellMessage,
    invalidates: () => [PlacesTag],
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId }) =>
        api.environments.local({ params: { workspaceId } }).pipe(
          Effect.match({
            onSuccess: (environment) =>
              EnvironmentShellMessage.OpenedLocal({
                environmentId: environment.id,
              }),
            onFailure: (error) =>
              EnvironmentShellMessage.FailedOpenLocal({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The classes of a switcher's button on the bar: as wide as its name. */
const switcher = cn(
  "h-8 min-w-0 shrink justify-start gap-2 px-2 font-medium max-sm:px-1.5",
);

/** The classes of the name in a switcher's button: cut short where it must be. */
const switcherName = cn(
  "min-w-0 truncate max-w-48 max-md:max-w-32 max-sm:max-w-20",
);

/** The strip's search field, which ⌘K focuses. */
const SearchRef = Html.ref("StripSearch", "input");

/** The folded bar's menu button, which Escape gives focus back to. */
const ToggleRef = sidebarToggleRef("SidebarToggle");

/** The screen, which "Skip to content" gives focus to. */
const MainRef = Html.ref("EnvironmentMain", "main");

const RequestsRoute = AppRoute.subset(["Requests"]);

/** The element the folded sidebar's button opens. */
const contentId = "environment-sidebar";

export const EnvironmentShellNoDeps = Html.component({
  name: "EnvironmentShell",
  props: Schema.Struct({
    environmentId: EnvironmentId.EnvironmentId,
    viewer: Viewer,
    /**
     * The person's workspaces and their environments, for the switchers.
     * Empty while they load, and on a stack with sign-in off.
     */
    places: Schema.Array(Place),
    now: Schema.DateTimeUtc,
    /**
     * The page holds what reads the environment until its watcher's
     * stream has begun (`EnvironmentPage`), so presence is asked of
     * nothing yet: asked before the stream, a machine connecting in
     * between would be missed.
     */
    held: Schema.Boolean,
    /**
     * The address shown, without its search: the folded sidebar is open
     * only at the address it was opened at.
     */
    path: Schema.String,
    /**
     * The Activity list shown, if it is: the bar then has no search, as
     * the list has its own.
     */
    requests: Schema.optional(RequestsRoute),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(ShellMenu),
    /** What the find box said about the identifier it was last given. */
    findError: Schema.NullOr(Schema.String),
    /** Why the person's own local environment could not be opened. */
    localError: Schema.NullOr(Schema.String),
    /**
     * Where the folded sidebar was opened, on a narrow window: open while
     * that is the address shown, so moving to another screen closes it.
     */
    navOpenAt: Schema.NullOr(Schema.String),
  }),
  message: EnvironmentShellMessage,
  // What the page draws inside the frame: the screens' links (`nav`, and
  // `settings` at the foot), the screen's status at the end of the bar,
  // and the screen itself.
  slots: ["nav", "settings", "status", "content"],
  queries: {
    presence: {
      queryMany: GetPresence,
      args: ({ props, model }) =>
        props.held
          ? []
          : Linked.asked(
              props.environmentId,
              props.viewer._tag === "SignedIn"
                ? (find(props.places, props.environmentId)?.place
                    .environments ?? [])
                : [],
              model.menu === "environments",
            ).map((environmentId) => ({
              environmentId: EnvironmentId.EnvironmentId.make(environmentId),
            })),
    },
    // Whose the other members' local environments are, by name: read only
    // when the workspace shown has one.
    members: {
      query: ListMembers,
      args: ({ props }) => {
        if (props.viewer._tag !== "SignedIn") return undefined;
        const here = find(props.places, props.environmentId);
        const viewer = props.viewer.person.id;
        return here?.place.environments.some(
          (environment) => Local.whose(environment, viewer) === "member",
        )
          ? { workspaceId: here.place.workspace.id }
          : undefined;
      },
    },
  },
  // An open menu and an old complaint are not worth restoring.
  restore: false,
}).make({
  init: () => ({
    menu: null,
    findError: null,
    localError: null,
    navOpenAt: null,
  }),
  update: {
    RequestedOpenMenu: ($, { menu }) => $.evolve({ menu }),
    // A menu that asks to close after another has opened is already closed.
    RequestedCloseMenu: ($, { menu }) =>
      $.model.menu === menu ? $.evolve({ menu: null }) : $.model,
    ClickedSignOut: ($) => $.run(SignOut.make()),
    FailedSignOut: ($) => $.model,
    // An identifier finds its request; anything else is a search.
    SubmittedFind: ($, { text }) => {
      const q = text.trim();
      if (q === "") {
        return $.evolve({ findError: null });
      }
      const id = Identifier.read(q);
      const { environmentId, requests } = $.props;
      return id !== undefined
        ? $.evolve({ findError: null }).run(
            FindRequest.make({ environmentId, id }),
          )
        : $.evolve({ findError: null }).run(
            Router.push(
              AppRoute,
              AppRoute.Requests({
                params: { environmentId },
                search: {
                  ...requests?.search,
                  q,
                  before: undefined,
                  request: undefined,
                },
              }),
            ).pipe(Command.asNoop),
          );
    },
    // Beside the list, as a row of it opens, so J and K go on from it.
    SucceededFind: ($, { requestId }) =>
      $.evolve({ findError: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Requests({
            params: { environmentId: $.props.environmentId },
            search: { ...$.props.requests?.search, request: requestId },
          }),
        ).pipe(Command.asNoop),
      ),
    PressedSearch: ($) =>
      $.run(HtmlCommand.Focus.make({ ref: SearchRef }).pipe(Command.asNoop)),
    FailedFind: ($, { message }) => $.evolve({ findError: message }),
    PickedNewLocal: ($) => {
      const { viewer, places, environmentId } = $.props;
      const here =
        viewer._tag === "SignedIn" ? find(places, environmentId) : undefined;
      return here === undefined
        ? $.model
        : $.evolve({ localError: null }).run(
            OpenLocal.make({ workspaceId: here.place.workspace.id }).pipe(
              Command.afterRefetch("10 seconds"),
            ),
          );
    },
    // Made just now: it opens on its webhooks, as any environment does
    // from `HomePage`, with the URL to capture one with.
    OpenedLocal: ($, { environmentId }) =>
      $.evolve({ localError: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Requests({ params: { environmentId } }),
        ).pipe(Command.asNoop),
      ),
    FailedOpenLocal: ($, { message }) => $.evolve({ localError: message }),
    ClickedSidebarToggle: ($) =>
      $.evolve({
        navOpenAt: $.model.navOpenAt === $.props.path ? null : $.props.path,
      }),
    PressedCloseSidebar: ($) =>
      $.evolve({ navOpenAt: null }).run(
        HtmlCommand.Focus.make({ ref: ToggleRef }).pipe(Command.asNoop),
      ),
    PressedSkipToContent: ($) =>
      $.run(HtmlCommand.Focus.make({ ref: MainRef }).pipe(Command.asNoop)),
  },
  // ⌘K, or Ctrl+K, wherever focus is, a field included: it types nothing.
  // Escape closes the folded sidebar while it is open, unless a menu in it
  // is, which Escape closes first.
  // Over Activity, whose own search ⌘K focuses, the bar has none.
  subscriptions: ({ model, props }) => [
    HtmlSubscription.shortcuts([
      ...(props.requests === undefined
        ? [
            {
              key: "k",
              mod: true,
              whileTyping: true,
              message: EnvironmentShellMessage.PressedSearch(),
            },
          ]
        : []),
      ...(model.navOpenAt === props.path && model.menu === null
        ? [
            {
              key: "Escape",
              whileTyping: true,
              message: EnvironmentShellMessage.PressedCloseSidebar(),
            },
          ]
        : []),
    ]),
  ],
  view: (h, model) => {
    const { environmentId, viewer, places, now } = h.props;
    const here =
      viewer._tag === "SignedIn" ? find(places, environmentId) : undefined;

    /** What presence said of an environment, if it was asked and answered. */
    const presenceOf = (id: EnvironmentId.EnvironmentId) =>
      Option.match(h.queries.presence.get({ environmentId: id }), {
        onNone: () => undefined,
        onSome: ({ result }) =>
          AsyncResult.isSuccess(result) ? result.value : undefined,
      });
    const linkOf = (environment: Environment) =>
      Linked.linkOf(environment.machine, presenceOf(environment.id));

    /** The machine's name as a tag, and whether it is online. */
    const machineTag = (link: Linked.Link) =>
      Badge(h, { class: cn("max-w-40 truncate max-sm:max-w-24") }).children(
        link.machine,
      );
    const linkWords = (link: Linked.Link) =>
      h.span
        .class(cn("ml-auto pl-4 text-xs text-faint-foreground"))
        .children(Linked.linkText(now, link));

    // Where another environment opens, as the dashboard opens one:
    // its webhooks.
    const webhooks = (id: EnvironmentId.EnvironmentId) =>
      href(AppRoute.Requests({ params: { environmentId: id } }));

    /** One of the frame's menus: its button, and the popup the button opens. */
    const barMenu = (
      name: ShellMenu,
      options: {
        readonly label: string;
        readonly items: ReadonlyArray<{
          readonly value: string;
          readonly label: string;
          readonly disabled?: boolean;
        }>;
        readonly align: "start" | "end";
        readonly side?: "top" | "bottom" | undefined;
        readonly trigger: (
          menu: Parameters<typeof MenuTrigger<EnvironmentShellMessage>>[1],
        ) => View.Input<EnvironmentShellMessage>;
        readonly popup: (
          menu: Parameters<typeof MenuItem<EnvironmentShellMessage>>[1] &
            Parameters<typeof MenuLinkItem<EnvironmentShellMessage>>[1] &
            Parameters<typeof MenuGroup<EnvironmentShellMessage>>[1] &
            Parameters<typeof MenuLabel<EnvironmentShellMessage>>[1] &
            Parameters<typeof MenuSeparator<EnvironmentShellMessage>>[1],
        ) => View.Input<EnvironmentShellMessage>;
        readonly onPicked?: (
          value: string,
        ) => EnvironmentShellMessage | undefined;
      },
    ) =>
      Menu(h, {
        key: name,
        props: {
          open: model.menu === name,
          items: options.items,
          align: options.align,
          side: options.side ?? "bottom",
          sideOffset: 6,
          // The page stays as it is behind an open menu.
          modal: false,
        },
        onEmit: {
          RequestedOpen: () =>
            EnvironmentShellMessage.RequestedOpenMenu({ menu: name }),
          RequestedClose: () =>
            EnvironmentShellMessage.RequestedCloseMenu({ menu: name }),
          Picked: ({ value }) => options.onPicked?.(value),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div
            .attr("data-menu", name)
            .class(cn("flex min-w-0"))
            .children(
              options.trigger(menu),
              MenuPositioner(h, menu).children(
                MenuPopup(h, menu, { class: cn("min-w-64") })
                  .attr("aria-label", options.label)
                  .children(options.popup(menu)),
              ),
            ),
      });

    // The environments of the workspace shown, hosted first and then those
    // a machine has linked, as the menu lists them.
    // The person's own local environment first, made or not, then other
    // members', then the shared ones a machine has linked.
    const me = viewer._tag === "SignedIn" ? viewer.person.id : undefined;
    const members = AsyncResult.isSuccess(h.queries.members)
      ? h.queries.members.value
      : undefined;
    const withLinks = (here?.place.environments ?? []).map((environment) => ({
      environment,
      link: linkOf(environment),
      whose: Local.whose(environment, me),
    }));
    const hosted = withLinks.filter(
      ({ link, whose }) => link === undefined && whose === "shared",
    );
    const mine = withLinks.find(({ whose }) => whose === "mine");
    const linked = [
      ...withLinks.filter(({ whose }) => whose === "member"),
      ...withLinks.filter(
        ({ link, whose }) => link !== undefined && whose === "shared",
      ),
    ];

    /** What an environment is called: another member's says whose. */
    const ownerOf = (environment: Environment) =>
      Local.whose(environment, me) === "member"
        ? Local.ownerName(environment, members)
        : undefined;
    const labelOf = (environment: Environment) => {
      const owner = ownerOf(environment);
      return owner === undefined
        ? environment.name
        : `${environment.name} · ${owner}`;
    };

    /**
     * How a local environment's machine stands, for the menu: one the
     * directory knows no machine for, and presence was not asked of, has
     * never been connected.
     */
    const menuConnection = (environment: Environment) => {
      const connection = Local.connectionOf(
        environment.machine,
        presenceOf(environment.id),
      );
      return connection._tag === "Unknown"
        ? ({ _tag: "Never" } as const)
        : connection;
    };

    // How the shown environment's machine stands, when it is a local one
    // (every one, with sign-in off) or a machine has linked it.
    const shownConnection =
      viewer._tag !== "SignedIn"
        ? Local.connectionOf(null, presenceOf(environmentId))
        : here !== undefined &&
            (here.environment.localTo !== null ||
              linkOf(here.environment) !== undefined)
          ? Local.connectionOf(
              here.environment.machine,
              presenceOf(environmentId),
            )
          : undefined;

    /**
     * The bar's compact form of it, after the switchers, on every screen,
     * on a line of its own below `md`. A region whose words are
     * read out when they change: it is there from the start, empty until
     * presence answers, so the first answer is read out too. On a phone
     * the machine's name is cut shorter, and the words stay: a dot alone
     * would say nothing.
     */
    const connectionStatus = (connection: Local.Connection) =>
      h.span
        .attrs({
          role: "status",
          "aria-live": "polite",
          "data-slot": "machine-status",
        })
        .class(
          cn(
            "flex min-w-0 items-center gap-2 px-2 text-xs font-normal text-faint-foreground md:ml-1",
            shellBarRow,
          ),
        )
        .children(
          // On a stack with sign-in off, a machine that never connected
          // is said nowhere: the stack reaches localhost itself, and most
          // of its screens are used with no machine at all.
          connection._tag !== "Unknown" &&
            !(connection._tag === "Never" && viewer._tag !== "SignedIn") && [
              Dot(h, {
                tone: connection._tag === "Online" ? "success" : "none",
              }),
              (connection._tag === "Online" || connection._tag === "Offline") &&
                Badge(h, { class: cn("max-w-40 truncate max-sm:max-w-24") })
                  .attr("title", connection.machine)
                  .children(connection.machine),
              h.span
                .class(cn("truncate"))
                .children(Local.connectionText(now, connection)),
            ],
        );

    const switchers = here !== undefined && [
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
              // A phone keeps the name alone, so the bar's first line fits.
              Avatar(h, { kind: "workspace", class: cn("max-sm:hidden") }),
              h.span.class(switcherName).children(here.place.workspace.name),
              Icons.Chevrons(h),
            ),
        popup: (menu) =>
          places.map((place) => {
            const [first] = place.environments;
            return first === undefined
              ? MenuItem(h, menu, { value: place.workspace.id })
                  .key(place.workspace.id)
                  .children(
                    Avatar(h, { kind: "workspace" }),
                    place.workspace.name,
                    h.span
                      .class(cn("ml-auto pl-4 text-xs text-faint-foreground"))
                      .children("No environments"),
                  )
              : MenuLinkItem(h, menu, {
                  value: place.workspace.id,
                  href: webhooks(first.id),
                  class: cn(
                    place.workspace.id === here.place.workspace.id &&
                      "font-medium",
                  ),
                })
                  .key(place.workspace.id)
                  .children(
                    Avatar(h, { kind: "workspace" }),
                    place.workspace.name,
                  );
          }),
      }),
      ShellBarSlash(h),
      barMenu("environments", {
        label: "Environments",
        align: "start",
        items: [
          ...hosted.map(({ environment }) => ({
            value: environment.id,
            label: labelOf(environment),
          })),
          mine === undefined
            ? { value: newLocal, label: Local.localLabel }
            : { value: mine.environment.id, label: Local.localLabel },
          ...linked.map(({ environment }) => ({
            value: environment.id,
            label: labelOf(environment),
          })),
          { value: "new", label: "New environment" },
        ],
        onPicked: (value) =>
          value === newLocal
            ? EnvironmentShellMessage.PickedNewLocal()
            : undefined,
        trigger: (menu) =>
          MenuTrigger(h, menu, { variant: "ghost", class: switcher })
            .attr("aria-label", `Environment: ${labelOf(here.environment)}`)
            .children(
              Dot(h, {
                tone: environmentTone(
                  here.environment,
                  linkOf(here.environment),
                ),
              }),
              h.span.class(switcherName).children(here.environment.name),
              ownerOf(here.environment) !== undefined &&
                h.span
                  .class(
                    cn(
                      "max-w-28 truncate font-normal text-muted-foreground max-md:hidden",
                    ),
                  )
                  .children(ownerOf(here.environment)),
              Icons.Chevrons(h),
            ),
        popup: (menu) => {
          /** What an item says after its name: its slug, or its machine. */
          const after = (
            environment: Environment,
            link: Linked.Link | undefined,
          ) => {
            if (link !== undefined) {
              return [machineTag(link), linkWords(link)];
            }
            if (environment.localTo !== null) {
              return h.span
                .class(cn("ml-auto pl-4 text-xs text-faint-foreground"))
                .children(
                  Local.connectionText(now, menuConnection(environment)),
                );
            }
            return Code(h, {
              class: cn("ml-auto pl-4 text-faint-foreground"),
            }).children(environment.slug);
          };
          const item = (
            environment: Environment,
            link: Linked.Link | undefined,
          ) => {
            const owner = ownerOf(environment);
            return MenuLinkItem(h, menu, {
              value: environment.id,
              href: webhooks(environment.id),
              class: cn(environment.id === environmentId && "font-medium"),
            })
              .key(environment.id)
              .attr(
                "aria-current",
                environment.id === environmentId ? "true" : undefined,
              )
              .children(
                Dot(h, { tone: environmentTone(environment, link) }),
                environment.name,
                owner !== undefined &&
                  h.span
                    .class(cn("max-w-28 truncate text-muted-foreground"))
                    .children(owner),
                after(environment, link),
              );
          };
          // The person's own, before it is made: picking it makes it.
          const notMade = () =>
            MenuItem(h, menu, { value: newLocal })
              .key(newLocal)
              .attr("data-slot", "new-local")
              .children(
                Dot(h, { tone: "none" }),
                Local.localLabel,
                h.span
                  .class(cn("ml-auto pl-4 text-xs text-faint-foreground"))
                  .children(
                    h.isRunning(OpenLocal) ? "opening…" : "not connected",
                  ),
              );
          return [
            hosted.length > 0 &&
              MenuGroup(h, menu, { group: "hosted" }).children(
                MenuLabel(h, menu, { group: "hosted" }).children("Hosted"),
                hosted.map(({ environment }) => item(environment, undefined)),
              ),
            MenuGroup(h, menu, { group: "linked" }).children(
              MenuLabel(h, menu, { group: "linked" }).children(
                "Linked from a machine",
              ),
              mine === undefined
                ? notMade()
                : item(mine.environment, mine.link),
              linked.map(({ environment, link }) => item(environment, link)),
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
          ];
        },
      }),
    ];

    const account =
      viewer._tag === "SignedIn" &&
      barMenu("account", {
        label: "Account",
        align: "start",
        // At the foot of the window, the menu opens upwards.
        side: "top",
        items: [{ value: "sign-out", label: "Sign out" }],
        onPicked: (value) =>
          value === "sign-out"
            ? EnvironmentShellMessage.ClickedSignOut()
            : undefined,
        trigger: (menu) =>
          MenuTrigger(h, menu, {
            variant: "ghost",
            class: cn("h-9 w-full justify-start gap-2.5 px-2 font-normal"),
          })
            .attr("aria-label", `Account: ${viewer.person.email}`)
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class(avatarVariants({ kind: "person" }))
                .children(Format.initials(viewer.person.name)),
              h.span
                .class(cn("min-w-0 flex-1 truncate text-left"))
                .children(viewer.person.name),
              Icons.Chevrons(h),
            ),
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
      });

    const open = model.navOpenAt !== null && model.navOpenAt === h.props.path;

    const search = h.form
      .class(cn("min-w-0 md:w-72 lg:w-96", shellBarRow))
      .attr("role", "search")
      .on("submit", ({ entries }) =>
        EnvironmentShellMessage.SubmittedFind({
          text: field(entries, "id"),
        }),
      )
      .children(
        InputGroup(h, { class: cn("h-8 bg-background shadow-none") }).children(
          InputIcon(h).children(Icons.Search(h)),
          h.input
            .ref(SearchRef)
            .class(
              cn(
                "min-w-0 flex-1 px-2 outline-none placeholder:text-faint-foreground",
              ),
            )
            .attrs({
              name: "id",
              type: "search",
              placeholder: "Search requests, bodies and headers",
              "aria-label": "Search requests, bodies and headers",
              "aria-keyshortcuts": "Meta+K Control+K",
              autocomplete: "off",
              spellcheck: "false",
              enterkeyhint: "search",
            }),
          Kbd(h, { class: cn("mr-2 shrink-0 max-md:hidden") })
            .attrs({ "aria-hidden": "true", title: "⌘K or Ctrl+K" })
            .children("⌘K"),
        ),
      );

    return Shell(h).children(
      h.button
        .attrs({ type: "button", "data-slot": "skip-to-content" })
        .on("click", EnvironmentShellMessage.PressedSkipToContent())
        .class(
          cn(
            "absolute -top-12 left-3 z-30 rounded-md bg-primary px-2.5 py-1.5 font-medium text-primary-foreground focus-visible:top-2.5",
          ),
        )
        .children("Skip to content"),
      ShellBar(h).children(
        h.a
          .class(markVariants())
          .attrs({
            href: webhooks(environmentId),
            "aria-label": "Activity",
          })
          .children(MarkIcon(h)),
        ShellBarSlash(h, { class: cn("max-sm:hidden") }),
        switchers,
        // The stack's one environment, by name; that sign-in is off is
        // said on hover here, and in Settings' General.
        viewer._tag !== "SignedIn" &&
          h.span
            .class(cn("flex min-w-0 items-center gap-2 px-2 font-medium"))
            .attrs({ "data-slot": "stack-environment", title: "Sign-in off" })
            .children(Dot(h, { tone: "warning" }), "local"),
        shownConnection !== undefined && connectionStatus(shownConnection),
        ShellBarSpacer(h),
        h.props.requests === undefined && search,
        h.div.class(cn("shrink-0 md:ml-2")).children(h.slots.status),
        SidebarToggle(h, {
          open,
          controls: contentId,
          onPress: EnvironmentShellMessage.ClickedSidebarToggle(),
          ref: ToggleRef,
        }),
      ),
      ShellBody(h).children(
        Sidebar(h).children(
          SidebarContent(h, { id: contentId, open }).children(
            SidebarNav(h, {
              label: "Environment",
              class: cn("flex-1"),
            }).children(
              h.slots.nav,
              SidebarFooter(h).children(
                h.slots.settings,
                SidebarItem(h, {
                  href: "/docs",
                  label: "Docs",
                  icon: Icons.BookOpen(h),
                  external: true,
                  trailing: h.span
                    .class(cn("text-faint-foreground"))
                    .children(
                      h.span
                        .attr("aria-hidden", "true")
                        .children(Icons.ExternalLink(h, 13)),
                      h.span
                        .class(cn("sr-only"))
                        .children("(opens in a new tab)"),
                    ),
                }),
              ),
            ),
            account,
          ),
        ),
        ShellMain(h).children(
          model.localError !== null &&
            h.p
              .class(cn("px-8 pt-2 text-xs text-destructive max-md:px-4"))
              .attr("role", "alert")
              .children(
                `Your local environment could not be opened. ${model.localError}`,
              ),
          model.findError !== null &&
            h.p
              .class(cn("px-8 pt-2 text-xs text-destructive max-md:px-4"))
              .attr("role", "alert")
              .children(model.findError),
          // Focused by "Skip to content", and never by Tab.
          h.main
            .ref(MainRef)
            .attrs({ id: "main", tabindex: "-1" })
            .class(cn("outline-none"))
            .children(h.slots.content),
        ),
      ),
    );
  },
});

export const EnvironmentShell = EnvironmentShellNoDeps.pipe(
  Component.provide([
    SignOut.layer,
    FindRequest.layer,
    OpenLocal.layer,
    GetPresence.layer,
    ListMembers.layer,
  ]),
);
