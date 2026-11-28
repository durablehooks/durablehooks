/**
 * The Settings screen: the environment and where its webhooks are sent,
 * the people in its workspace, its API keys, and the workspace's other
 * environments. The address says which section is open. The sections that
 * change something, keys and environments, are components of their own,
 * each with what it keeps while a person works in it.
 *
 * A stack with sign-in off has no accounts, workspaces or keys, so there
 * the screen is the environment alone.
 */
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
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
import * as Format from "../../domain/Format.ts";
import { ListMembers } from "../../queries/ListMembers.ts";
import { AppRoute, href, type SettingsSection } from "../../routes.ts";
import { EnvironmentsSection } from "./EnvironmentsSection.ts";
import { KeysSection } from "./KeysSection.ts";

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
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Settings")],
  view: (h) => {
    const { route, now, ingest, place } = h.props;
    const { environmentId } = route.params;
    const section = place === null ? "general" : route.search.section;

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

    const members = () =>
      Section(h).children(
        SectionHeader(h, {
          title: "Members",
          description: `People who can see and change the ${place?.workspace.name ?? ""} workspace.`,
        }),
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
        ),
      );

    return Page(h).children(
      PageHeader(h, { title: "Settings" }),
      h.div.class(cn("flex gap-8 max-md:flex-col max-md:gap-4")).children(
        SideNav(h, {
          label: "Settings",
          class: cn("w-45 shrink-0 max-md:w-auto"),
        }).children(
          sections
            .filter((each) => place !== null || each.section === "general")
            .map((each) =>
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
                .children(each.label),
            ),
        ),
        h.div.class(cn("min-w-0 flex-1")).children(
          section === "general"
            ? general()
            : section === "members"
              ? members()
              : section === "keys"
                ? KeysSection(h, { props: { environmentId, now } })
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
  Component.provide(ListMembers.layer),
);
