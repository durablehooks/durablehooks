/**
 * The bar across the top of an environment: which workspace and which
 * environment this is, with a menu to switch each, the box that finds a
 * request by its identifier, and the account menu. It keeps which menu is
 * open and what the find box last said to itself, so the screen under it
 * holds none of that.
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
 * makes it (`OpenLocal`) and opens it. Other members' local environments
 * follow, named with their owner's name (never an address: the members
 * are read for it), then the shared environments a machine has linked.
 *
 * Beside the switchers, a local environment's bar says how its machine
 * stands, on every tab: its name and "online", when it last connected, or
 * "not connected". The words are read out when they change, and they
 * change as soon as presence is read again, which the environment's
 * watcher asks for the moment a machine connects or leaves.
 *
 * A stack with sign-in off has one environment and no accounts, so there
 * the bar names it and offers nothing to switch to, and says beside it
 * how its machine stands: it is the local environment.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Router, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Menu } from "@effect/ui-kit";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Avatar, avatarVariants } from "#ui/avatar";
import { Badge } from "#ui/badge";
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

/** The menus of the bar. One is open at a time, or none. */
const BarMenu = Schema.Literals(["workspaces", "environments", "account"]);
type BarMenu = typeof BarMenu.Type;

export const EnvironmentBarMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: { menu: BarMenu },
  RequestedCloseMenu: { menu: BarMenu },
  ClickedSignOut: {},
  FailedSignOut: {},
  SubmittedFind: { text: Schema.String },
  SucceededFind: { requestId: RequestId },
  FailedFind: { message: Schema.String },
  /** Picked their own local environment, which is not made yet. */
  PickedNewLocal: {},
  OpenedLocal: { environmentId: EnvironmentId.EnvironmentId },
  FailedOpenLocal: { message: Schema.String },
});
type EnvironmentBarMessage = typeof EnvironmentBarMessage.Type;

export class SignOut extends Command.Service<SignOut>()("session/SignOut", {
  success: Schema.Union([EnvironmentBarMessage, Component.Noop]),
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => EnvironmentBarMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

/**
 * Finds the request an identifier leads to: itself for a request's, and
 * the request it was made for, for a delivery's.
 */
export class FindRequest extends Command.Service<FindRequest>()(
  "requests/FindRequest",
  {
    args: {
      environmentId: EnvironmentId.EnvironmentId,
      id: Identifier.Identifier,
    },
    success: EnvironmentBarMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, id }) => {
        const lookup: Effect.Effect<RequestId, unknown> =
          Identifier.isRequestId(id)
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
        return lookup.pipe(
          Effect.match({
            onSuccess: (requestId) =>
              EnvironmentBarMessage.SucceededFind({ requestId }),
            onFailure: (error) => {
              const failure = Failure.from(error);
              return EnvironmentBarMessage.FailedFind({
                message:
                  failure.reason === "not-found"
                    ? Identifier.missing(id)
                    : failure.message,
              });
            },
          }),
        );
      };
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
    success: EnvironmentBarMessage,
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
              EnvironmentBarMessage.OpenedLocal({
                environmentId: environment.id,
              }),
            onFailure: (error) =>
              EnvironmentBarMessage.FailedOpenLocal({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The classes of a switcher's button. */
const switcher = cn("h-7.5 gap-2 px-2 font-medium");

export const EnvironmentBarNoDeps = Html.component({
  name: "EnvironmentBar",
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
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(BarMenu),
    /** What the find box said about the identifier it was last given. */
    findError: Schema.NullOr(Schema.String),
    /** Why the person's own local environment could not be opened. */
    localError: Schema.NullOr(Schema.String),
  }),
  message: EnvironmentBarMessage,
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
  init: () => ({ menu: null, findError: null, localError: null }),
  update: {
    RequestedOpenMenu: ($, { menu }) => $.evolve({ menu }),
    // A menu that asks to close after another has opened is already closed.
    RequestedCloseMenu: ($, { menu }) =>
      $.model.menu === menu ? $.evolve({ menu: null }) : $.model,
    ClickedSignOut: ($) => $.run(SignOut.make()),
    FailedSignOut: ($) => $.model,
    SubmittedFind: ($, { text }) => {
      if (text.trim() === "") {
        return $.evolve({ findError: null });
      }
      const id = Identifier.read(text);
      return id === undefined
        ? $.evolve({ findError: Identifier.expected })
        : $.evolve({ findError: null }).run(
            FindRequest.make({ environmentId: $.props.environmentId, id }),
          );
    },
    SucceededFind: ($, { requestId }) =>
      $.evolve({ findError: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Request({
            params: { environmentId: $.props.environmentId, requestId },
          }),
        ).pipe(Command.asNoop),
      ),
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
    OpenedLocal: ($, { environmentId }) =>
      $.evolve({ localError: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Overview({ params: { environmentId } }),
        ).pipe(Command.asNoop),
      ),
    FailedOpenLocal: ($, { message }) => $.evolve({ localError: message }),
  },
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

    const overview = (id: EnvironmentId.EnvironmentId) =>
      href(AppRoute.Overview({ params: { environmentId: id } }));

    const slash = () =>
      h.span
        .attr("aria-hidden", "true")
        .class(cn("text-lg font-light text-input"))
        .children("/");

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
          menu: Parameters<typeof MenuTrigger<EnvironmentBarMessage>>[1],
        ) => View.Input<EnvironmentBarMessage>;
        readonly popup: (
          menu: Parameters<typeof MenuItem<EnvironmentBarMessage>>[1] &
            Parameters<typeof MenuLinkItem<EnvironmentBarMessage>>[1] &
            Parameters<typeof MenuGroup<EnvironmentBarMessage>>[1] &
            Parameters<typeof MenuLabel<EnvironmentBarMessage>>[1] &
            Parameters<typeof MenuSeparator<EnvironmentBarMessage>>[1],
        ) => View.Input<EnvironmentBarMessage>;
        readonly onPicked?: (
          value: string,
        ) => EnvironmentBarMessage | undefined;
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
            EnvironmentBarMessage.RequestedOpenMenu({ menu: name }),
          RequestedClose: () =>
            EnvironmentBarMessage.RequestedCloseMenu({ menu: name }),
          Picked: ({ value }) => options.onPicked?.(value),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div.attr("data-menu", name).children(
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
     * The bar's compact form of it, on every tab. A region whose words are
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
            "flex min-w-0 items-center gap-2 text-xs font-normal text-faint-foreground",
          ),
        )
        .children(
          connection._tag !== "Unknown" && [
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
              Avatar(h, { kind: "workspace" }),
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
                    Avatar(h, { kind: "workspace" }),
                    place.workspace.name,
                    h.span
                      .class(cn("ml-auto pl-4 text-xs text-faint-foreground"))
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
                  .children(
                    Avatar(h, { kind: "workspace" }),
                    place.workspace.name,
                  );
          }),
      }),
      slash(),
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
            ? EnvironmentBarMessage.PickedNewLocal()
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
              h.span
                .class(cn("max-w-40 truncate max-sm:max-w-20"))
                .children(here.environment.name),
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
              href: overview(environment.id),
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
      shownConnection !== undefined && connectionStatus(shownConnection),
    ];

    const account =
      viewer._tag === "SignedIn" &&
      barMenu("account", {
        label: "Account",
        align: "end",
        items: [{ value: "sign-out", label: "Sign out" }],
        onPicked: (value) =>
          value === "sign-out"
            ? EnvironmentBarMessage.ClickedSignOut()
            : undefined,
        trigger: (menu) =>
          menu
            .trigger({
              element: h.button.class(
                avatarVariants({ kind: "person", class: cn("size-6.5") }),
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
      });

    return h.div.children(
      h.div
        .class(
          cn("flex h-13 items-center gap-2.5 px-5 max-sm:gap-1.5 max-sm:px-4"),
        )
        .children(
          // On a phone the bar opens with the workspace: the mark and the
          // slash after it make room for the two names.
          h.a
            .class(markVariants({ class: cn("max-sm:hidden") }))
            .attrs({ href: overview(environmentId), "aria-label": "Overview" })
            .children(MarkIcon(h)),
          slash().class(cn("max-sm:hidden")),
          switchers,
          viewer._tag !== "SignedIn" &&
            h.span
              .class(cn("flex items-center gap-2 px-2 font-medium"))
              .children(
                Dot(h, { tone: "warning" }),
                "local",
                Badge(h).children("Sign-in off"),
                shownConnection !== undefined &&
                  connectionStatus(shownConnection),
              ),
          h.span.class(cn("flex-1")),
          h.form
            .class(cn("w-60 max-md:hidden"))
            .attr("role", "search")
            .on("submit", ({ entries }) =>
              EnvironmentBarMessage.SubmittedFind({
                text: field(entries, "id"),
              }),
            )
            .children(
              InputGroup(h, { class: cn("h-7.5 shadow-none") }).children(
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
            .attrs({ href: "/docs", target: "_blank", rel: "noreferrer" })
            .children("Docs"),
          account,
        ),
      model.findError !== null &&
        h.p
          .class(cn("px-5 pb-2 text-right text-xs text-destructive"))
          .attr("role", "alert")
          .children(model.findError),
      model.localError !== null &&
        h.p
          .class(cn("px-5 pb-2 text-xs text-destructive"))
          .attr("role", "alert")
          .children(
            `Your local environment could not be opened. ${model.localError}`,
          ),
    );
  },
});

export const EnvironmentBar = EnvironmentBarNoDeps.pipe(
  Component.provide([
    SignOut.layer,
    FindRequest.layer,
    OpenLocal.layer,
    GetPresence.layer,
    ListMembers.layer,
  ]),
);
