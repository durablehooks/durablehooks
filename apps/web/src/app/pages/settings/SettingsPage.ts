/**
 * The Settings screen: the environment and where its webhooks are sent,
 * the people in its workspace, its API keys, and the workspace's other
 * environments. The address says which section is open. The sections that
 * change something, keys and environments, are components of their own,
 * each with what it keeps while a person works in it.
 *
 * A stack with sign-in off has no accounts, workspaces or keys, so there
 * the screen is the environment and its alerts alone.
 *
 * On a deployment that sends mail, a member whose role may invite (an
 * owner or an admin) is also shown the form that invites someone, and the
 * invitations still pending under the members (`InvitationsSection.ts`).
 * Their role is read off the members' list, which names each member's.
 * Anyone else, and everyone where no mail is sent, sees the members alone.
 *
 * Alerts (`AlertsSection.ts`) say who is told when one of the
 * environment's destinations fails: the members by mail, where offered,
 * and a webhook. A stack with sign-in off has them too, with the webhook
 * alone.
 *
 * Apart from those, under "Your account", are the person's own passkeys
 * (`PasskeysSection.ts`): theirs in every workspace, not this
 * environment's. Only where the deployment offers passkeys, and so never
 * with sign-in off.
 *
 * Where billing is on, the workspace's section has Usage
 * (`UsageSection.ts`): its plan, the period, the billable deliveries it
 * used against the allowance, and each environment's share. Where it is
 * off, or with sign-in off, there is no Usage to list.
 *
 * The side list ends with Get started, a link to that screen, which is how it is
 * reached once setting up is done and the sidebar no longer lists it.
 *
 * Whether mail and passkeys are offered is a read of its own
 * (`GetSignInMethods`), and so is whether billing is (`GetWorkspaceUsage`).
 * Only an answer that says no hides what it is about; a read that failed
 * says so in one line beside the sections, with Try again, rather than
 * leave an owner thinking there are no invitations, or no plan.
 */
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { mayInvite } from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Avatar } from "#ui/avatar";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { SideNav, SideNavLink } from "#ui/nav";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { BadgeTip, InfoTip } from "#ui/tooltip";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Format from "#lib/format";
import { roleOf } from "../../domain/Invitations.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { GetWorkspaceUsage } from "../../queries/GetWorkspaceUsage.ts";
import { ListMembers } from "../../queries/ListMembers.ts";
import { SignInMethodsTag, UsageTag } from "../../queries/tags.ts";
import { AppRoute, href, type SettingsSection } from "../../routes.ts";
import { ClosureSection } from "./ClosureSection.ts";
import { AlertsSection } from "./AlertsSection.ts";
import { EnvironmentsSection } from "./EnvironmentsSection.ts";
import { InvitationsSection } from "./InvitationsSection.ts";
import { KeysSection } from "./KeysSection.ts";
import { PasskeysSection } from "./PasskeysSection.ts";
import { PaymentSection } from "./PaymentSection.ts";
import { UsageSection } from "./UsageSection.ts";

const SettingsRoute = AppRoute.subset(["Settings"]);

export const SettingsPageMessage = UiSchema.TaggedEnum({
  /**
   * Asked to read again what the deployment offers: how it signs people
   * in, and whether it holds the workspace to a plan.
   */
  ClickedReadAgain: {},
});

/**
 * Reads again what the deployment offers, after a failed read: how it
 * signs people in, and the workspace's usage. A read that had answered is
 * read once more, which costs nothing a person sees.
 */
export class ReadSettingsAgain extends Command.Service<ReadSettingsAgain>()(
  "settings/ReadSettingsAgain",
  { invalidates: () => [SignInMethodsTag, UsageTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** What Settings says when it could not learn what the deployment offers. */
export const methodsUnread = "Invitations and passkeys are hidden.";
/** What Settings says when it could not read the workspace's usage. */
export const usageUnread = "Usage is hidden.";
/** What Settings says when it could read neither. */
export const bothUnread = "Invitations, passkeys and usage are hidden.";

const sections: ReadonlyArray<{
  readonly section: SettingsSection;
  readonly label: string;
}> = [
  { section: "general", label: "General" },
  { section: "members", label: "Members" },
  { section: "keys", label: "API keys" },
  { section: "environments", label: "Environments" },
  { section: "usage", label: "Usage" },
  { section: "alerts", label: "Alerts" },
];

/** The sections a stack with sign-in off has. */
const localSections: ReadonlyArray<SettingsSection> = ["general", "alerts"];

/** The sections that are the person's own, in every workspace. */
const accountSections: ReadonlyArray<{
  readonly section: SettingsSection;
  readonly label: string;
}> = [{ section: "passkeys", label: "Passkeys" }];

export const SettingsPageNoDeps = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({
    route: SettingsRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /**
     * The environment and its workspace, with the workspace's environments.
     * `null` on a stack with sign-in off, which has neither.
     */
    place: Schema.NullOr(
      Schema.Struct({
        workspace: Workspace,
        environment: Environment,
        environments: Schema.Array(Environment),
      }),
    ),
    /**
     * The account looking, whose role in the workspace says whether they
     * may invite. `null` on a stack with sign-in off.
     */
    viewerId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({}),
  message: SettingsPageMessage,
  queries: {
    members: {
      query: ListMembers,
      args: ({ props }) =>
        props.place !== null &&
        (props.route.search.section === "members" ||
          props.route.search.section === "general")
          ? { workspaceId: props.place.workspace.id }
          : undefined,
    },
    // Whether mail invites, and whether passkeys are offered: asked by
    // any screen of a signed-in person, since the side lists Passkeys
    // only where they are.
    methods: {
      query: GetSignInMethods,
      args: ({ props }) => (props.place !== null ? {} : undefined),
    },
    // The workspace's plan and usage: asked by any screen of a signed-in
    // person, since the side lists Usage only where billing is on.
    usage: {
      query: GetWorkspaceUsage,
      args: ({ props }) =>
        props.place !== null
          ? { workspaceId: props.place.workspace.id }
          : undefined,
    },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedReadAgain: ($) => $.run(ReadSettingsAgain.make()),
  },
  head: () => [Head.title("Settings")],
  view: (h) => {
    const { route, now, ingest, place, viewerId } = h.props;
    const { environmentId } = route.params;
    const passkeys =
      AsyncResult.isSuccess(h.queries.methods) &&
      h.queries.methods.value.passkeys;
    const methodsFailed =
      place !== null && AsyncResult.isFailure(h.queries.methods);
    const usage = h.queries.usage;
    const billing =
      AsyncResult.isSuccess(usage) && usage.value.billing === true
        ? usage.value
        : undefined;
    const usageFailed = place !== null && AsyncResult.isFailure(usage);
    const unread =
      methodsFailed && usageFailed
        ? bothUnread
        : methodsFailed
          ? methodsUnread
          : usageFailed
            ? usageUnread
            : undefined;
    const asked =
      place === null && !localSections.includes(route.search.section)
        ? "general"
        : route.search.section;
    // An address that names Passkeys where none are offered, or Usage
    // where billing is off, shows General.
    const section =
      (asked === "passkeys" &&
        AsyncResult.isSuccess(h.queries.methods) &&
        !passkeys) ||
      (asked === "usage" &&
        AsyncResult.isSuccess(usage) &&
        billing === undefined)
        ? "general"
        : asked;
    const link = (each: {
      readonly section: SettingsSection;
      readonly label: string;
    }) =>
      SideNavLink(h, {
        href: href(
          AppRoute.Settings({
            params: route.params,
            search: { section: each.section },
          }),
        ),
        current: each.section === section,
      })
        .key(each.section)
        .children(each.label);

    const general = () =>
      Section(h).children(
        SectionHeader(h, {
          title: place?.environment.name ?? "Local environment",
          beside:
            place === null
              ? BadgeTip(h, {
                  key: "sign-in-off",
                  props: {
                    text: "Sign-in off",
                    tip: "No accounts or API keys: anyone who can reach this stack can use it",
                  },
                })
              : undefined,
        }),
        Details(h).children(
          Detail(h, {
            label: "Send webhooks to",
            value: Code(h).children(`${ingest}/<source>`),
            title: `${ingest}/<source>`,
            after: [
              CopyButton(h, {
                key: "copy:ingest",
                props: {
                  text: `${ingest}/<source>`,
                  label: "Copy the ingest address",
                },
              }),
              InfoTip(h, {
                key: "source-path",
                props: {
                  text: "The first part of the path names the source: …/stripe is the source stripe",
                  label: "About the source in the path",
                },
              }),
            ],
          }),
          Detail(h, {
            label: "Identifier",
            value: Code(h).children(environmentId),
            title: environmentId,
            after: CopyButton(h, {
              key: "copy:identifier",
              props: { text: environmentId, label: "Copy the identifier" },
            }),
          }),
          // Its workspace is not a row: the bar's switcher names it.
          place !== null &&
            Detail(h, {
              label: "Created",
              value: Format.day(place.environment.createdAt),
            }),
        ),
      );

    const members = () => {
      const mail =
        AsyncResult.isSuccess(h.queries.methods) &&
        h.queries.methods.value.mail;
      const role =
        viewerId !== null && AsyncResult.isSuccess(h.queries.members)
          ? roleOf(h.queries.members.value, viewerId)
          : undefined;
      const table = membersTable();
      return Section(h).children(
        SectionHeader(h, { title: "Members" }),
        place !== null && mail && role !== undefined && mayInvite(role)
          ? InvitationsSection(h, {
              // Another workspace starts over.
              key: place.workspace.id,
              props: { workspaceId: place.workspace.id, role, now },
              slots: { members: table },
            })
          : table,
      );
    };

    const membersTable = () =>
      TableFrame(h).children(
        AsyncResult.match(h.queries.members, {
          onInitial: () => Loading(h, { shape: "table" }),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            Table(h).children(
              TableHeader(h).children(
                h.tr.children(
                  TableHead(h).children("Member"),
                  TableHead(h).children("Role"),
                  TableHead(h, { align: "end", hideBelow: "sm" }).children(
                    "Joined",
                  ),
                ),
              ),
              TableBody(h).children(
                value.map((member) =>
                  TableRow(h)
                    .key(member.userId)
                    .children(
                      TableCell(h, { class: cn("py-2") }).children(
                        h.div
                          .class(cn("flex items-center gap-2.5 leading-snug"))
                          .children(
                            Avatar(h, { kind: "person" }).children(
                              Format.initials(member.name),
                            ),
                            h.div
                              .class(cn("min-w-0"))
                              .children(
                                h.div
                                  .class(cn("truncate font-medium"))
                                  .children(member.name),
                                h.div
                                  .class(
                                    cn(
                                      "truncate text-xs text-muted-foreground",
                                    ),
                                  )
                                  .children(member.email),
                              ),
                          ),
                      ),
                      TableCell(h, { class: cn("capitalize") }).children(
                        member.role,
                      ),
                      TableCell(h, {
                        align: "end",
                        hideBelow: "sm",
                        class: cn("text-muted-foreground"),
                      }).children(Format.day(member.joinedAt)),
                    ),
                ),
              ),
            ),
        }),
      );

    return Page(h, { width: "readable" }).children(
      PageHeader(h, { title: "Settings" }),
      h.div.class(cn("flex gap-8 max-md:flex-col max-md:gap-4")).children(
        h.div
          .class(cn("flex w-45 shrink-0 flex-col gap-4 max-md:w-auto"))
          .children(
            SideNav(h, { label: "Settings" }).children(
              sections
                .filter(
                  (each) =>
                    (place !== null || localSections.includes(each.section)) &&
                    (each.section !== "usage" || billing !== undefined),
                )
                .map(link),
              place !== null &&
                SideNavLink(h, { href: "/mcp/apps", current: false })
                  .attrs({ target: "_blank", rel: "noreferrer" })
                  .key("connected-apps")
                  .children("Connected apps"),
              // Get started, once the sidebar no longer lists it.
              SideNavLink(h, {
                href: href(AppRoute.Setup({ params: route.params })),
                current: false,
              })
                .key("setup")
                .children("Get started"),
            ),
            unread !== undefined &&
              State(h, {
                alert: true,
                class: cn("px-3 py-4"),
                title: "Some settings could not be loaded",
                text: unread,
                action: Button(h, {
                  variant: "outline",
                  size: "sm",
                  onPress: SettingsPageMessage.ClickedReadAgain(),
                }).children("Try again"),
              }).key("unread"),
            place !== null &&
              passkeys &&
              h.div
                .key("account")
                .children(
                  h.p
                    .class(
                      cn(
                        "mb-1 px-2.5 text-xs font-medium text-muted-foreground",
                      ),
                    )
                    .children("Your account"),
                  SideNav(h, { label: "Your account" }).children(
                    accountSections.map(link),
                  ),
                ),
          ),
        // A setting reads as a form does: no wider than a line of prose.
        h.div.class(cn("max-w-3xl min-w-0 flex-1")).children(
          section === "general"
            ? h.div.class(cn("space-y-8")).children(
                general(),
                place &&
                  viewerId &&
                  AsyncResult.isSuccess(h.queries.methods) &&
                  h.queries.methods.value.closure &&
                  AsyncResult.isSuccess(h.queries.members) &&
                  roleOf(h.queries.members.value, viewerId) === "owner" &&
                  ClosureSection(h, {
                    key: place.workspace.id,
                    props: { workspace: place.workspace },
                  }),
              )
            : section === "members"
              ? members()
              : section === "keys"
                ? KeysSection(h, { props: { environmentId, now } })
                : section === "alerts"
                  ? AlertsSection(h, { props: { environmentId, now } })
                  : section === "usage"
                    ? place !== null &&
                      (billing !== undefined
                        ? [
                            UsageSection(h, billing),
                            billing.payment &&
                              PaymentSection(h, {
                                key: place.workspace.id,
                                props: {
                                  workspaceId: place.workspace.id,
                                  usage: billing,
                                },
                              }),
                          ]
                        : AsyncResult.isInitial(usage) && Loading(h))
                    : section === "passkeys"
                      ? place !== null &&
                        AsyncResult.match(h.queries.methods, {
                          onInitial: () => Loading(h),
                          onFailure: () => false,
                          onSuccess: () => PasskeysSection(h, { props: {} }),
                        })
                      : place !== null &&
                        EnvironmentsSection(h, {
                          props: {
                            workspace: place.workspace,
                            environmentId,
                            environments: place.environments,
                          },
                        }),
        ),
      ),
    );
  },
});

export const SettingsPage = SettingsPageNoDeps.pipe(
  Component.provide([
    ListMembers.layer,
    GetSignInMethods.layer,
    GetWorkspaceUsage.layer,
    ReadSettingsAgain.layer,
  ]),
);
