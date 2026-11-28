/**
 * The Settings screen: the environment and where its webhooks are sent,
 * the people in its workspace, its API keys, and the workspace's other
 * environments.
 *
 * A stack with sign-in off has no accounts, workspaces or keys, so there
 * the screen is the environment alone.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { type ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { DisplayName, Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { SideNav, SideNavLink } from "#ui/nav";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Secret, SecretValue } from "#ui/secret";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import {
  RowLink,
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
import { ListKeys, ListMembers } from "../../queries/ListKeys.ts";
import { KeysTag, PlacesTag } from "../../queries/tags.ts";
import { AppRoute, href, type SettingsSection } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const SettingsRoute = AppRoute.subset(["Settings"]);

/**
 * A new key's secret, from the moment the API answers until the person is
 * done with it. Redacted, so that the message log, and the devtools that
 * read it, see a placeholder where the secret is.
 */
const IssuedSecret = Schema.Redacted(Schema.String);

export const SettingsPageMessage = UiSchema.TaggedEnum({
  SubmittedKeyForm: { name: Schema.String },
  SucceededIssueKey: { name: Schema.String, secret: IssuedSecret },
  FailedIssueKey: { message: Schema.String },
  ClickedDismissSecret: {},
  ClickedRevokeKey: { keyId: ApiKeyId },
  ClickedConfirmRevoke: {},
  CancelledRevoke: {},
  CompletedRevokeKey: { message: Schema.NullOr(Schema.String) },
  SubmittedEnvironmentForm: { name: Schema.String },
  SucceededCreateEnvironment: { environmentId: EnvironmentId },
  FailedCreateEnvironment: { message: Schema.String },
});

const isDisplayName = Schema.is(DisplayName);
const badName = "A name is 1 to 64 characters, with no space at either end.";

export class IssueKey extends Command.Service<IssueKey>()("keys/IssueKey", {
  args: { environmentId: EnvironmentId, name: DisplayName },
  success: SettingsPageMessage,
  invalidates: () => [KeysTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, name }) =>
        api.keys.issue({ params: { environmentId }, payload: { name } }).pipe(
          Effect.match({
            onSuccess: (issued) =>
              SettingsPageMessage.SucceededIssueKey({
                name: issued.key.name,
                secret: Redacted.make(issued.secret),
              }),
            onFailure: (error) =>
              SettingsPageMessage.FailedIssueKey({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class RevokeKey extends Command.Service<RevokeKey>()("keys/RevokeKey", {
  args: { environmentId: EnvironmentId, keyId: ApiKeyId },
  success: SettingsPageMessage,
  invalidates: () => [KeysTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.keys.revoke({ params }).pipe(
          Effect.match({
            onSuccess: () =>
              SettingsPageMessage.CompletedRevokeKey({ message: null }),
            onFailure: (error) =>
              SettingsPageMessage.CompletedRevokeKey({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class CreateEnvironment extends Command.Service<CreateEnvironment>()(
  "places/CreateEnvironment",
  {
    args: { workspaceId: Workspace.fields.id, name: DisplayName },
    success: SettingsPageMessage,
    invalidates: () => [PlacesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, name }) =>
        api.environments
          .create({ params: { workspaceId }, payload: { name } })
          .pipe(
            Effect.match({
              onSuccess: (environment) =>
                SettingsPageMessage.SucceededCreateEnvironment({
                  environmentId: environment.id,
                }),
              onFailure: (error) =>
                SettingsPageMessage.FailedCreateEnvironment({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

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
  model: Schema.Struct({
    /** A key just issued: its secret is shown once, then gone. */
    issued: Schema.NullOr(
      Schema.Struct({ name: Schema.String, secret: IssuedSecret }),
    ),
    /**
     * How many keys this screen has issued. The form for the next one is
     * keyed by it, so the name typed for the last one is gone.
     */
    keysIssued: Schema.Number,
    keyError: Schema.NullOr(Schema.String),
    /** The key a person has asked to revoke, until they confirm or cancel. */
    revoking: Schema.NullOr(ApiKeyId),
    environmentError: Schema.NullOr(Schema.String),
  }),
  message: SettingsPageMessage,
  // A key's secret must never be written to the browser's history.
  restore: false,
  queries: {
    keys: {
      query: ListKeys,
      args: ({ props }) =>
        props.place !== null && props.route.search.section === "keys"
          ? { environmentId: props.route.params.environmentId }
          : undefined,
    },
    members: {
      query: ListMembers,
      args: ({ props }) =>
        props.place !== null && props.route.search.section === "members"
          ? { workspaceId: props.place.workspace.id }
          : undefined,
    },
  },
}).make({
  init: () => ({
    issued: null,
    keysIssued: 0,
    keyError: null,
    revoking: null,
    environmentError: null,
  }),
  update: {
    SubmittedKeyForm: ($, { name }) => {
      const trimmed = name.trim();
      return isDisplayName(trimmed)
        ? $.evolve({ keyError: null }).run(
            IssueKey.make({
              environmentId: $.props.route.params.environmentId,
              name: trimmed,
            }),
          )
        : $.evolve({ keyError: badName });
    },
    SucceededIssueKey: ($, { name, secret }) =>
      $.evolve({
        issued: { name, secret },
        keysIssued: $.model.keysIssued + 1,
        keyError: null,
      }),
    FailedIssueKey: ($, { message }) => $.evolve({ keyError: message }),
    ClickedDismissSecret: ($) => $.evolve({ issued: null }),
    ClickedRevokeKey: ($, { keyId }) => $.evolve({ revoking: keyId }),
    CancelledRevoke: ($) => $.evolve({ revoking: null }),
    ClickedConfirmRevoke: ($) =>
      $.model.revoking === null
        ? $.model
        : $.evolve({ revoking: null }).run(
            RevokeKey.make({
              environmentId: $.props.route.params.environmentId,
              keyId: $.model.revoking,
            }),
          ),
    CompletedRevokeKey: ($, { message }) => $.evolve({ keyError: message }),
    SubmittedEnvironmentForm: ($, { name }) => {
      const trimmed = name.trim();
      const { place } = $.props;
      if (place === null) return $.model;
      return isDisplayName(trimmed)
        ? $.evolve({ environmentError: null }).run(
            CreateEnvironment.make({
              workspaceId: place.workspace.id,
              name: trimmed,
            }),
          )
        : $.evolve({ environmentError: badName });
    },
    // A new environment is opened at once: it is what the person asked for.
    SucceededCreateEnvironment: ($, { environmentId }) =>
      $.run(
        Router.push(
          AppRoute,
          AppRoute.Overview({ params: { environmentId } }),
        ).pipe(Command.asNoop),
      ),
    FailedCreateEnvironment: ($, { message }) =>
      $.evolve({ environmentError: message }),
  },
  head: () => [Head.title("Settings")],
  view: (h, model) => {
    const { route, now, ingest, place } = h.props;
    const { environmentId } = route.params;
    const section = place === null ? "general" : route.search.section;

    /** What goes wrong with a form, under it. */
    const problem = (message: string | null) =>
      message !== null &&
      Hint(h, { tone: "destructive", class: "mb-3" })
        .attr("role", "alert")
        .children(message);

    /** A form of one field: a name, and the button that makes the thing. */
    const nameForm = (options: {
      readonly placeholder: string;
      readonly label: string;
      readonly busy: boolean;
      readonly submit: string;
    }) => [
      h.input.class(inputVariants({ class: "min-w-0 flex-1" })).attrs({
        name: "name",
        type: "text",
        placeholder: options.placeholder,
        "aria-label": options.label,
        maxlength: "64",
        autocomplete: "off",
        required: "",
      }),
      Button(h, { loading: options.busy, props: { type: "submit" } }).children(
        options.busy ? "Creating…" : options.submit,
      ),
    ];

    const nameOf = (entries: ReadonlyArray<readonly [string, string]>) =>
      entries.find(([name]) => name === "name")?.[1] ?? "";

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
        Hint(h, { class: "mt-3" }).children(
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
                        TableCell(h, { class: "py-2" }).children(
                          h.div
                            .class(cn("flex items-center gap-2.5 leading-snug"))
                            .children(
                              h.span
                                .attr("aria-hidden", "true")
                                .class(
                                  cn(
                                    "grid size-6 shrink-0 place-items-center rounded-full bg-linear-to-br from-inbound-from to-inbound-to",
                                    "text-2xs font-semibold tracking-wide text-spectrum-foreground",
                                  ),
                                )
                                .children(Format.initials(member.name)),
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
                        TableCell(h, { class: "capitalize" }).children(
                          member.role,
                        ),
                        TableCell(h, {
                          align: "end",
                          hideBelow: "sm",
                          class: "text-muted-foreground",
                        }).children(Format.day(member.joinedAt)),
                      ),
                  ),
                ),
              ),
          }),
        ),
      );

    const keyRow = (key: ApiKey) =>
      TableRow(h)
        .key(key.id)
        .children(
          TableCell(h, { class: "font-medium" }).children(key.name),
          TableCell(h, { class: "text-muted-foreground" }).children(
            Code(h).children(`${key.hint}…`),
          ),
          TableCell(h, { hideBelow: "sm" }).children(
            key.revokedAt === null
              ? Status(h).children(Dot(h, { tone: "success" }), "Active")
              : Status(h, { class: "text-muted-foreground" }).children(
                  Dot(h, { tone: "none" }),
                  `Revoked ${Format.day(key.revokedAt)}`,
                ),
          ),
          TableCell(h, {
            align: "end",
            class: "text-muted-foreground",
          }).children(
            key.lastUsedAt === null
              ? "Never used"
              : Format.ago(now, key.lastUsedAt),
          ),
          TableCell(h, { align: "end" }).children(
            key.revokedAt === null &&
              Button(h, {
                variant: "outline",
                size: "sm",
                onPress: SettingsPageMessage.ClickedRevokeKey({
                  keyId: key.id,
                }),
              }).children("Revoke"),
          ),
        );

    const keys = () => {
      const revoking =
        model.revoking !== null && AsyncResult.isSuccess(h.queries.keys)
          ? h.queries.keys.value.find((key) => key.id === model.revoking)
          : undefined;
      return Section(h).children(
        SectionHeader(h, {
          title: "API keys",
          description:
            "For the CLI, CI and agents. A key works in this environment and no other.",
        }),
        model.issued !== null &&
          Banner(h, {
            variant: "success",
            class: "mb-3 flex-nowrap items-start gap-4 px-4 py-3.5",
          })
            .attr("role", "status")
            .children(
              h.div.class(cn("min-w-0 flex-1")).children(
                h.strong
                  .class(cn("font-medium"))
                  .children(`"${model.issued.name}" was created`),
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(
                    "Copy the key now. It is shown this once and cannot be read again.",
                  ),
                Secret(h, { class: "mt-2.5" }).children(
                  SecretValue(h).children(Redacted.value(model.issued.secret)),
                  CopyButton(h, {
                    key: "secret",
                    props: {
                      text: model.issued.secret,
                      label: "Copy the key",
                    },
                  }),
                ),
              ),
              Button(h, {
                variant: "outline",
                size: "sm",
                onPress: SettingsPageMessage.ClickedDismissSecret(),
              }).children("Done"),
            ),
        h.form
          // A new form once a key is made, so the name typed for it is gone.
          // Keyed by a count, never by the secret: a key is part of the
          // instance's path, which the devtools show.
          .key(`new-key:${model.keysIssued}`)
          .attr("data-slot", "new-key-form")
          .class(cn("mb-3 flex max-w-130 gap-2"))
          .on("submit", ({ entries }) =>
            SettingsPageMessage.SubmittedKeyForm({ name: nameOf(entries) }),
          )
          .children(
            nameForm({
              placeholder: "Name, such as deploy pipeline",
              label: "Name of the new key",
              busy: h.isRunning(IssueKey),
              submit: "Create key",
            }),
          ),
        problem(model.keyError),
        TableFrame(h).children(
          AsyncResult.match(h.queries.keys, {
            onInitial: () => Loading(h),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value }) =>
              value.length === 0
                ? State(h, {
                    title: "No API keys",
                    text: "A key lets a program use this environment without a person signing in.",
                  })
                : Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Name"),
                        TableHead(h).children("Key"),
                        TableHead(h, { hideBelow: "sm" }).children("State"),
                        TableHead(h, { align: "end" }).children("Last used"),
                        TableHead(h, { align: "end" }).children(
                          h.span.class(cn("sr-only")).children("Revoke"),
                        ),
                      ),
                    ),
                    TableBody(h).children(value.map(keyRow)),
                  ),
          }),
        ),
        // The question is asked of the key in the Model. Once it is
        // answered there is no key to name, so the dialog goes at once
        // instead of fading out with another title.
        AlertDialog(h, {
          props: { open: model.revoking !== null },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => SettingsPageMessage.CancelledRevoke(),
            Settled: () => undefined,
          },
          view: (alertDialog) =>
            h.div.children(
              alertDialog.portal(h.dialog)?.children(
                AlertDialogBackdrop(h, alertDialog, {
                  class: "data-[ending-style]:transition-none",
                }),
                AlertDialogViewport(h, alertDialog).children(
                  AlertDialogPopup(h, alertDialog, {
                    size: "sm",
                    class: "data-[ending-style]:transition-none",
                  }).children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        `Revoke "${revoking?.name ?? "this key"}"?`,
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        "Anything using it stops working at once. A revoked key cannot be brought back.",
                      ),
                    ),
                    AlertDialogFooter(h).children(
                      // Focus starts on the answer that changes nothing.
                      alertDialog
                        .initialFocus(
                          alertDialog.close(
                            h.button.class(
                              buttonVariants({ variant: "outline" }),
                            ),
                          ),
                        )
                        .children("Keep it"),
                      Button(h, {
                        variant: "destructive",
                        onPress: SettingsPageMessage.ClickedConfirmRevoke(),
                      }).children("Revoke key"),
                    ),
                  ),
                ),
              ),
            ),
        }),
      );
    };

    const environments = () =>
      Section(h).children(
        SectionHeader(h, {
          title: "Environments",
          description: `Each environment of ${place?.workspace.name ?? "the workspace"} has its own webhook data, routing, keys and ingest address.`,
        }),
        h.form
          .attr("data-slot", "new-environment-form")
          .class(cn("mb-3 flex max-w-130 gap-2"))
          .on("submit", ({ entries }) =>
            SettingsPageMessage.SubmittedEnvironmentForm({
              name: nameOf(entries),
            }),
          )
          .children(
            nameForm({
              placeholder: "Name, such as staging",
              label: "Name of the new environment",
              busy: h.isRunning(CreateEnvironment),
              submit: "Create environment",
            }),
          ),
        problem(model.environmentError),
        TableFrame(h).children(
          Table(h).children(
            TableHeader(h).children(
              h.tr.children(
                TableHead(h).children("Name"),
                TableHead(h, { hideBelow: "md" }).children("Identifier"),
                TableHead(h, { align: "end", hideBelow: "sm" }).children(
                  "Created",
                ),
              ),
            ),
            TableBody(h).children(
              (place?.environments ?? []).map((environment) =>
                TableRow(h, { link: true })
                  .key(environment.id)
                  .children(
                    TableCell(h).children(
                      RowLink(h, {
                        href: href(
                          AppRoute.Overview({
                            params: { environmentId: environment.id },
                          }),
                        ),
                        class: "font-medium",
                      }).children(environment.name),
                      environment.id === environmentId && [
                        " ",
                        Badge(h, { class: "ml-1.5 align-middle" }).children(
                          "This one",
                        ),
                      ],
                    ),
                    TableCell(h, {
                      hideBelow: "md",
                      class: "text-muted-foreground",
                    }).children(Code(h).children(environment.id)),
                    TableCell(h, {
                      align: "end",
                      hideBelow: "sm",
                      class: "text-muted-foreground",
                    }).children(Format.day(environment.createdAt)),
                  ),
              ),
            ),
          ),
        ),
      );

    return Page(h).children(
      PageHeader(h, { title: "Settings" }),
      h.div.class(cn("flex gap-8 max-md:flex-col max-md:gap-4")).children(
        SideNav(h, {
          label: "Settings",
          class: "w-45 shrink-0 max-md:w-auto",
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
        h.div
          .class(cn("min-w-0 flex-1"))
          .children(
            section === "general"
              ? general()
              : section === "members"
                ? members()
                : section === "keys"
                  ? keys()
                  : environments(),
          ),
      ),
    );
  },
});

export const SettingsPage = SettingsPageNoDeps.pipe(
  Component.provide([
    ListKeys.layer,
    ListMembers.layer,
    IssueKey.layer,
    RevokeKey.layer,
    CreateEnvironment.layer,
  ]),
);
