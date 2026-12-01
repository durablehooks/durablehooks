/**
 * The Settings screen: the environment and where its webhooks are sent,
 * the people in its workspace, its API keys, and the workspace's other
 * environments. The address says which section is open. The sections that
 * change something, keys and environments, are components of their own,
 * each with what it keeps while a person works in it.
 *
 * A stack with sign-in off has no accounts, workspaces or keys, so there
 * the screen is the environment alone.
 *
 * On a deployment that sends mail, a member whose role may invite (an
 * owner or an admin) is also shown the form that invites someone, and the
 * invitations still pending under the members (`InvitationsSection.ts`).
 * Their role is read off the members' list, which names each member's.
 * Anyone else, and everyone where no mail is sent, sees the members alone.
 *
 * Apart from those, under "Your account", are the person's own passkeys
 * (`PasskeysSection.ts`): theirs in every workspace, not this
 * environment's. Only where the deployment offers passkeys, and so never
 * with sign-in off.
 */
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { mayInvite } from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Avatar } from "#ui/avatar";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { Hint } from "#ui/label";
import { SideNav, SideNavLink } from "#ui/nav";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading } from "#ui/state";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Format from "#lib/format";
import { roleOf } from "../../domain/Invitations.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { ListMembers } from "../../queries/ListMembers.ts";
import { AppRoute, href, type SettingsSection } from "../../routes.ts";
import { EnvironmentsSection } from "./EnvironmentsSection.ts";
import { InvitationsSection } from "./InvitationsSection.ts";
import { KeysSection } from "./KeysSection.ts";
import { PasskeysSection } from "./PasskeysSection.ts";

const SettingsRoute = AppRoute.subset(["Settings"]);

const sections: ReadonlyArray<{
  readonly section: SettingsSection;
  readonly label: string;
}> = [
  { section: "general", label: "General" },
  { section: "members", label: "Members" },
  { section: "keys", label: "API keys" },
  { section: "environments", label: "Environments" },
];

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
  message: Schema.Never,
  queries: {
    members: {
      query: ListMembers,
      args: ({ props }) =>
        props.place !== null && props.route.search.section === "members"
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
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Settings")],
  view: (h) => {
    const { route, now, ingest, place, viewerId } = h.props;
    const { environmentId } = route.params;
    const passkeys =
      AsyncResult.isSuccess(h.queries.methods) &&
      h.queries.methods.value.passkeys;
    const asked = place === null ? "general" : route.search.section;
    // An address that names Passkeys where none are offered shows General.
    const section =
      asked === "passkeys" &&
      AsyncResult.isSuccess(h.queries.methods) &&
      !passkeys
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
          description:
            place === null
              ? "This stack runs with sign-in off: it has no accounts, workspaces or API keys, and anyone who can reach it can do everything."
              : `An environment of the ${place.workspace.name} workspace, with its own webhook data and its own ingest address.`,
        }),
        Details(h).children(
          Detail(h, {
            label: "Send webhooks to",
            value: Code(h).children(`${ingest}/<source>`),
            title: `${ingest}/<source>`,
            after: CopyButton(h, {
              key: "copy:ingest",
              props: {
                text: `${ingest}/<source>`,
                label: "Copy the ingest address",
              },
            }),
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
          place !== null &&
            Detail(h, {
              label: "Created",
              value: Format.day(place.environment.createdAt),
            }),
          place !== null &&
            Detail(h, { label: "Workspace", value: place.workspace.name }),
        ),
        Hint(h, { class: cn("mt-3") }).children(
          "The first part of the path after the address names the source: ",
          Code(h).children(`${ingest}/stripe`),
          " is the source ",
          Code(h).children("stripe"),
          ".",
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
        SectionHeader(h, {
          title: "Members",
          description: `People who can see and change the ${place?.workspace.name ?? ""} workspace.`,
        }),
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
          onInitial: () => Loading(h),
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

    return Page(h).children(
      PageHeader(h, { title: "Settings" }),
      h.div.class(cn("flex gap-8 max-md:flex-col max-md:gap-4")).children(
        h.div
          .class(cn("flex w-45 shrink-0 flex-col gap-4 max-md:w-auto"))
          .children(
            SideNav(h, { label: "Settings" }).children(
              sections
                .filter((each) => place !== null || each.section === "general")
                .map(link),
            ),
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
        h.div.class(cn("min-w-0 flex-1")).children(
          section === "general"
            ? general()
            : section === "members"
              ? members()
              : section === "keys"
                ? KeysSection(h, { props: { environmentId, now } })
                : section === "passkeys"
                  ? place !== null && PasskeysSection(h, { props: {} })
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
  Component.provide([ListMembers.layer, GetSignInMethods.layer]),
);
