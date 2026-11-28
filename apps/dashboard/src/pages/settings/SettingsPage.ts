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
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CopyButton } from "../../components/CopyButton.ts";
import {
  Dot,
  Empty,
  failureOf,
  Loading,
  Problem,
} from "../../components/Parts.ts";
import * as Format from "../../domain/Format.ts";
import { ListKeys, ListMembers } from "../../queries/ListKeys.ts";
import { KeysTag, PlacesTag } from "../../queries/tags.ts";
import { AppRoute, href, type SettingsSection } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const SettingsRoute = AppRoute.subset(["Settings"]);

export const SettingsPageMessage = UiSchema.TaggedEnum({
  SubmittedKeyForm: { name: Schema.String },
  SucceededIssueKey: { name: Schema.String, secret: Schema.String },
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
                secret: issued.secret,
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
      Schema.Struct({ name: Schema.String, secret: Schema.String }),
    ),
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
      $.evolve({ issued: { name, secret }, keyError: null }),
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

    const field = (label: string, value: string, copy?: string) =>
      h.div
        .key(label)
        .class("fact")
        .children(
          h.dt.children(label),
          h.dd.children(
            h.span.class("mono").attr("title", value).children(value),
            copy !== undefined &&
              CopyButton(h, {
                key: `copy:${label}`,
                props: { text: value, label: copy },
              }),
          ),
        );

    const general = () =>
      h.div
        .class("section")
        .children(
          h.div
            .class("head")
            .children(
              h.div.children(
                h.h2.children(place?.environment.name ?? "Local environment"),
                h.p.children(
                  place === null
                    ? "This stack runs with sign-in off: it has no accounts, workspaces or API keys, and anyone who can reach it can do everything."
                    : `An environment of the ${place.workspace.name} workspace, with its own webhook data and its own ingest address.`,
                ),
              ),
            ),
          h.dl
            .class("facts")
            .children(
              field(
                "Send webhooks to",
                `${ingest}/<source>`,
                "Copy the ingest address",
              ),
              field("Identifier", environmentId, "Copy the identifier"),
              place !== null &&
                field("Created", Format.day(place.environment.createdAt)),
              place !== null && field("Workspace", place.workspace.name),
            ),
          h.p
            .class("muted small")
            .children(
              "The first part of the path after the address names the source: ",
              h.span.class("mono").children(`${ingest}/stripe`),
              " is the source ",
              h.span.class("mono").children("stripe"),
              ".",
            ),
        );

    const members = () =>
      h.div.class("section").children(
        h.div
          .class("head")
          .children(
            h.div.children(
              h.h2.children("Members"),
              h.p.children(
                `People who can see and change the ${place?.workspace.name ?? ""} workspace.`,
              ),
            ),
          ),
        h.div.class("tablewrap").children(
          AsyncResult.match(h.queries.members, {
            onInitial: () => Loading(h),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value }) =>
              h.table.children(
                h.thead.children(
                  h.tr.children(
                    h.th.children("Member"),
                    h.th.children("Role"),
                    h.th.class("r opt2").children("Joined"),
                  ),
                ),
                h.tbody.children(
                  value.map((member) =>
                    h.tr
                      .key(member.userId)
                      .children(
                        h.td.children(
                          h.div
                            .class("who")
                            .children(
                              h.span
                                .class("avatar round initials")
                                .attr("aria-hidden", "true")
                                .children(Format.initials(member.name)),
                              h.div.children(
                                h.div.class("strong").children(member.name),
                                h.div
                                  .class("muted small")
                                  .children(member.email),
                              ),
                            ),
                        ),
                        h.td.class("capital").children(member.role),
                        h.td
                          .class("r muted opt2")
                          .children(Format.day(member.joinedAt)),
                      ),
                  ),
                ),
              ),
          }),
        ),
      );

    const keyRow = (key: ApiKey) =>
      h.tr.key(key.id).children(
        h.td.class("strong").children(key.name),
        h.td.class("mono muted").children(`${key.hint}…`),
        h.td
          .class("opt2")
          .children(
            key.revokedAt === null
              ? h.span.class("st").children(Dot(h, "delivered"), "Active")
              : h.span
                  .class("st muted")
                  .children(
                    Dot(h, "none"),
                    `Revoked ${Format.day(key.revokedAt)}`,
                  ),
          ),
        h.td
          .class("r muted")
          .children(
            key.lastUsedAt === null
              ? "Never used"
              : Format.ago(now, key.lastUsedAt),
          ),
        h.td.class("r").children(
          key.revokedAt === null &&
            h.button
              .class("btn sm")
              .attr("type", "button")
              .on(
                "click",
                SettingsPageMessage.ClickedRevokeKey({ keyId: key.id }),
              )
              .children("Revoke"),
        ),
      );

    const keys = () => {
      const revoking =
        model.revoking !== null && AsyncResult.isSuccess(h.queries.keys)
          ? h.queries.keys.value.find((key) => key.id === model.revoking)
          : undefined;
      return h.div.class("section").children(
        h.div
          .class("head")
          .children(
            h.div.children(
              h.h2.children("API keys"),
              h.p.children(
                "For the CLI, CI and agents. A key works in this environment and no other.",
              ),
            ),
          ),
        model.issued !== null &&
          h.div
            .class("notice")
            .attr("role", "status")
            .children(
              h.div.children(
                h.strong.children(`"${model.issued.name}" was created`),
                h.p.children(
                  "Copy the key now. It is shown this once and cannot be read again.",
                ),
                h.div.class("secret mono").children(
                  h.span.children(model.issued.secret),
                  CopyButton(h, {
                    key: "secret",
                    props: { text: model.issued.secret, label: "Copy the key" },
                  }),
                ),
              ),
              h.button
                .class("btn sm")
                .attr("type", "button")
                .on("click", SettingsPageMessage.ClickedDismissSecret())
                .children("Done"),
            ),
        h.form
          // A new form once a key is made, so the name typed for it is gone.
          .key(`new-key:${model.issued?.secret ?? ""}`)
          .class("inline")
          .on("submit", ({ entries }) =>
            SettingsPageMessage.SubmittedKeyForm({
              name: entries.find(([name]) => name === "name")?.[1] ?? "",
            }),
          )
          .children(
            h.input.class("input").attrs({
              name: "name",
              type: "text",
              placeholder: "Name, such as deploy pipeline",
              "aria-label": "Name of the new key",
              maxlength: "64",
              autocomplete: "off",
              required: "",
            }),
            h.button
              .class("btn primary")
              .attr("type", "submit")
              .disabled(h.isRunning(IssueKey))
              .children(h.isRunning(IssueKey) ? "Creating…" : "Create key"),
          ),
        model.keyError !== null &&
          h.p.class("error").attr("role", "alert").children(model.keyError),
        h.div.class("tablewrap").children(
          AsyncResult.match(h.queries.keys, {
            onInitial: () => Loading(h),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value }) =>
              value.length === 0
                ? Empty(
                    h,
                    "No API keys",
                    "A key lets a program use this environment without a person signing in.",
                  )
                : h.table.children(
                    h.thead.children(
                      h.tr.children(
                        h.th.children("Name"),
                        h.th.children("Key"),
                        h.th.class("opt2").children("State"),
                        h.th.class("r").children("Last used"),
                        h.th
                          .class("r")
                          .children(h.span.class("sr").children("Revoke")),
                      ),
                    ),
                    h.tbody.children(value.map(keyRow)),
                  ),
          }),
        ),
        h.dialog
          .class("dialog")
          .attr("aria-label", "Revoke this key?")
          .modal(model.revoking !== null)
          .on("cancel", SettingsPageMessage.CancelledRevoke())
          .on("close", SettingsPageMessage.CancelledRevoke())
          .children(
            h.h2.children(`Revoke "${revoking?.name ?? "this key"}"?`),
            h.p.children(
              "Anything using it stops working at once. A revoked key cannot be brought back.",
            ),
            h.div
              .class("actions")
              .children(
                h.button
                  .class("btn")
                  .attr("type", "button")
                  .on("click", SettingsPageMessage.CancelledRevoke())
                  .children("Keep it"),
                h.button
                  .class("btn danger")
                  .attr("type", "button")
                  .on("click", SettingsPageMessage.ClickedConfirmRevoke())
                  .children("Revoke key"),
              ),
          ),
      );
    };

    const environments = () =>
      h.div.class("section").children(
        h.div
          .class("head")
          .children(
            h.div.children(
              h.h2.children("Environments"),
              h.p.children(
                `Each environment of ${place?.workspace.name ?? "the workspace"} has its own webhook data, routing, keys and ingest address.`,
              ),
            ),
          ),
        h.form
          .class("inline")
          .on("submit", ({ entries }) =>
            SettingsPageMessage.SubmittedEnvironmentForm({
              name: entries.find(([name]) => name === "name")?.[1] ?? "",
            }),
          )
          .children(
            h.input.class("input").attrs({
              name: "name",
              type: "text",
              placeholder: "Name, such as staging",
              "aria-label": "Name of the new environment",
              maxlength: "64",
              autocomplete: "off",
              required: "",
            }),
            h.button
              .class("btn primary")
              .attr("type", "submit")
              .disabled(h.isRunning(CreateEnvironment))
              .children(
                h.isRunning(CreateEnvironment)
                  ? "Creating…"
                  : "Create environment",
              ),
          ),
        model.environmentError !== null &&
          h.p
            .class("error")
            .attr("role", "alert")
            .children(model.environmentError),
        h.div.class("tablewrap").children(
          h.table.children(
            h.thead.children(
              h.tr.children(
                h.th.children("Name"),
                h.th.class("opt").children("Identifier"),
                h.th.class("r opt2").children("Created"),
              ),
            ),
            h.tbody.children(
              (place?.environments ?? []).map((environment) =>
                h.tr
                  .key(environment.id)
                  .class("link")
                  .children(
                    h.td.children(
                      h.a
                        .class("rowlink strong")
                        .attr(
                          "href",
                          href(
                            AppRoute.Overview({
                              params: { environmentId: environment.id },
                            }),
                          ),
                        )
                        .children(environment.name),
                      environment.id === environmentId && [
                        " ",
                        h.span.class("tag").children("This one"),
                      ],
                    ),
                    h.td.class("mono muted opt").children(environment.id),
                    h.td
                      .class("r muted opt2")
                      .children(Format.day(environment.createdAt)),
                  ),
              ),
            ),
          ),
        ),
      );

    return h.div.class("page").children(
      h.div.class("head").children(h.h1.children("Settings")),
      h.div.class("settings").children(
        h.nav
          .class("sidenav")
          .attr("aria-label", "Settings")
          .children(
            sections
              .filter((each) => place !== null || each.section === "general")
              .map((each) =>
                h.a
                  .key(each.section)
                  .attr(
                    "href",
                    href(
                      AppRoute.Settings({
                        params: route.params,
                        search: { section: each.section },
                      }),
                    ),
                  )
                  .attr(
                    "aria-current",
                    each.section === section ? "page" : undefined,
                  )
                  .children(each.label),
              ),
          ),
        h.div.children(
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
