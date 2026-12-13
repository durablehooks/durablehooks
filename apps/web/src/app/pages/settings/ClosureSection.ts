/** Explicit, non-restorable confirmation for a sole owner's hosted workspace. */
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Section, SectionHeader } from "#ui/page";
import { field } from "../../domain/Form.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { FormProblem } from "./NameForm.ts";

const Message = UiSchema.TaggedEnum({
  Choose: { account: Schema.Boolean },
  Cancel: {},
  Submit: { confirmation: Schema.String },
  Failed: { message: Schema.String },
  Closed: {},
});
const phrase = (account: boolean) =>
  account ? "DELETE ACCOUNT" : "DELETE WORKSPACE";
export class Close extends Command.Service<Close>()("settings/Close", {
  args: { workspaceId: Workspace.fields.id, account: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, account }) =>
        api.usage
          .closeWorkspace({
            params: { workspaceId },
            payload: { account, confirmation: phrase(account) },
          })
          .pipe(
            Effect.match({
              onFailure: (error) =>
                Message.Failed({ message: Failure.from(error).message }),
              onSuccess: () => {
                globalThis.location.replace("/");
                return Message.Closed();
              },
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
export const ClosureSection = Html.component({
  name: "ClosureSection",
  props: Schema.Struct({ workspace: Workspace }),
  model: Schema.Struct({
    account: Schema.NullOr(Schema.Boolean),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
})
  .make({
    init: () => ({ account: null, error: null }),
    update: {
      Choose: ($, { account }) => $.evolve({ account, error: null }),
      Cancel: ($) => $.evolve({ account: null, error: null }),
      Submit: ($, { confirmation }) => {
        const account = $.model.account;
        if (account === null || confirmation !== phrase(account))
          return $.evolve({ error: "Type the confirmation exactly." });
        return $.evolve({ error: null }).run(
          Close.make({ workspaceId: $.props.workspace.id, account }),
        );
      },
      Failed: ($, { message }) => $.evolve({ error: message }),
      Closed: ($) => $.evolve({ account: null, error: null }),
    },
    view: (h, { account, error }) => {
      const busy = h.isRunning(Close);
      return Section(h).children(
        SectionHeader(h, { title: "Delete workspace or account" }),
        h.div.class(cn("space-y-3 text-sm")).children(
          h.p.children(
            "Deleting ",
            h.strong.children(h.props.workspace.name),
            " revokes access and queues all environments, webhook history and secrets for permanent deletion. Scheduled deliveries may still run until cleanup. Export anything you need first. Usage, billing and audit records may remain.",
          ),
          h.p
            .class(cn("text-muted-foreground"))
            .children(
              "Sign in within the last 15 minutes. Resolve invitations and wait for subscriptions and checkouts to end. For shared workspaces, contact support.",
            ),
          account === null
            ? h.div.class(cn("flex flex-wrap gap-2")).children(
                Button(h, {
                  variant: "destructive-outline",
                  onPress: Message.Choose({ account: false }),
                }).children("Delete workspace"),
                Button(h, {
                  variant: "destructive-outline",
                  onPress: Message.Choose({ account: true }),
                }).children("Delete account"),
              )
            : h.form
                .class(cn("space-y-3 rounded-lg border p-4"))
                .on("submit", ({ entries }) =>
                  Message.Submit({
                    confirmation: field(entries, "confirmation"),
                  }),
                )
                .children(
                  h.p.children(
                    account
                      ? "This also deletes your account and ends all sessions. You must have no other workspace memberships."
                      : "Your account remains. Opening the dashboard creates a new Personal workspace if you have none left.",
                  ),
                  h.label.class(cn("block space-y-2")).children(
                    "To confirm, type " + phrase(account),
                    h.input.class(inputVariants()).attrs({
                      name: "confirmation",
                      type: "text",
                      autocomplete: "off",
                      required: "",
                    }),
                  ),
                  FormProblem(h, error),
                  h.div.class(cn("flex flex-wrap gap-2")).children(
                    Button(h, {
                      variant: "destructive",
                      loading: busy,
                      props: { type: "submit" },
                    }).children(
                      account
                        ? "Permanently delete account and workspace"
                        : "Permanently delete workspace",
                    ),
                    Button(h, {
                      variant: "outline",
                      props: { disabled: busy, type: "button" },
                      onPress: Message.Cancel(),
                    }).children("Cancel"),
                  ),
                ),
          h.a
            .attr("href", "/support")
            .class(cn("block underline"))
            .children("Get support or report an incident"),
        ),
      );
    },
  })
  .pipe(Component.provide(Close.layer));
