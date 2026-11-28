/**
 * The API keys section of Settings: an environment's keys, the form that
 * issues one, and the question asked before one is revoked. It keeps a
 * new key's secret to itself, from the moment the API answers until the
 * person is done with it, and never lets it into the browser's history.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { type ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, UiSchema } from "@effect/ui";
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
import { Banner } from "#ui/banner";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Section, SectionHeader } from "#ui/page";
import { Secret, SecretValue } from "#ui/secret";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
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
import { field } from "../../domain/Form.ts";
import * as Format from "../../domain/Format.ts";
import { ListKeys } from "../../queries/ListKeys.ts";
import { KeysTag } from "../../queries/tags.ts";
import * as Failure from "../../services/Failure.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import { badName, FormProblem, isDisplayName, NameFields } from "./NameForm.ts";

/**
 * A new key's secret. Redacted, so that the message log, and the devtools
 * that read it, see a placeholder where the secret is.
 */
const IssuedSecret = Schema.Redacted(Schema.String);

export const KeysSectionMessage = UiSchema.TaggedEnum({
  SubmittedKeyForm: { name: Schema.String },
  SucceededIssueKey: { name: Schema.String, secret: IssuedSecret },
  FailedIssueKey: { message: Schema.String },
  ClickedDismissSecret: {},
  ClickedRevokeKey: { keyId: ApiKeyId },
  ClickedConfirmRevoke: {},
  CancelledRevoke: {},
  CompletedRevokeKey: { message: Schema.NullOr(Schema.String) },
});

export class IssueKey extends Command.Service<IssueKey>()("keys/IssueKey", {
  args: { environmentId: EnvironmentId, name: DisplayName },
  success: KeysSectionMessage,
  invalidates: () => [KeysTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, name }) =>
        api.keys.issue({ params: { environmentId }, payload: { name } }).pipe(
          Effect.match({
            onSuccess: (issued) =>
              KeysSectionMessage.SucceededIssueKey({
                name: issued.key.name,
                secret: Redacted.make(issued.secret),
              }),
            onFailure: (error) =>
              KeysSectionMessage.FailedIssueKey({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class RevokeKey extends Command.Service<RevokeKey>()("keys/RevokeKey", {
  args: { environmentId: EnvironmentId, keyId: ApiKeyId },
  success: KeysSectionMessage,
  invalidates: () => [KeysTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.keys.revoke({ params }).pipe(
          Effect.match({
            onSuccess: () =>
              KeysSectionMessage.CompletedRevokeKey({ message: null }),
            onFailure: (error) =>
              KeysSectionMessage.CompletedRevokeKey({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const KeysSectionNoDeps = Html.component({
  name: "KeysSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    /** A key just issued: its secret is shown once, then gone. */
    issued: Schema.NullOr(
      Schema.Struct({ name: Schema.String, secret: IssuedSecret }),
    ),
    /**
     * How many keys this section has issued. The form for the next one is
     * keyed by it, so the name typed for the last one is gone.
     */
    keysIssued: Schema.Number,
    keyError: Schema.NullOr(Schema.String),
    /** The key a person has asked to revoke, until they confirm or cancel. */
    revoking: Schema.NullOr(ApiKeyId),
  }),
  message: KeysSectionMessage,
  // A key's secret must never be written to the browser's history.
  restore: false,
  queries: {
    keys: {
      query: ListKeys,
      args: ({ props }) => ({ environmentId: props.environmentId }),
    },
  },
}).make({
  init: () => ({
    issued: null,
    keysIssued: 0,
    keyError: null,
    revoking: null,
  }),
  update: {
    SubmittedKeyForm: ($, { name }) => {
      const trimmed = name.trim();
      return isDisplayName(trimmed)
        ? $.evolve({ keyError: null }).run(
            IssueKey.make({
              environmentId: $.props.environmentId,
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
              environmentId: $.props.environmentId,
              keyId: $.model.revoking,
            }),
          ),
    CompletedRevokeKey: ($, { message }) => $.evolve({ keyError: message }),
  },
  view: (h, model) => {
    const { now } = h.props;

    const keyRow = (key: ApiKey) =>
      TableRow(h)
        .key(key.id)
        .children(
          TableCell(h, { class: cn("font-medium") }).children(key.name),
          TableCell(h, { class: cn("text-muted-foreground") }).children(
            Code(h).children(`${key.hint}…`),
          ),
          TableCell(h, { hideBelow: "sm" }).children(
            key.revokedAt === null
              ? Status(h).children(Dot(h, { tone: "success" }), "Active")
              : Status(h, { class: cn("text-muted-foreground") }).children(
                  Dot(h, { tone: "none" }),
                  `Revoked ${Format.day(key.revokedAt)}`,
                ),
          ),
          TableCell(h, {
            align: "end",
            class: cn("text-muted-foreground"),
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
                onPress: KeysSectionMessage.ClickedRevokeKey({
                  keyId: key.id,
                }),
              }).children("Revoke"),
          ),
        );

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
          class: cn("mb-3 flex-nowrap items-start gap-4 px-4 py-3.5"),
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
              Secret(h, { class: cn("mt-2.5") }).children(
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
              onPress: KeysSectionMessage.ClickedDismissSecret(),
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
          KeysSectionMessage.SubmittedKeyForm({ name: field(entries, "name") }),
        )
        .children(
          NameFields(h, {
            placeholder: "Name, such as deploy pipeline",
            label: "Name of the new key",
            busy: h.isRunning(IssueKey),
            submit: "Create key",
          }),
        ),
      FormProblem(h, model.keyError),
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
      // The question is asked of the key in the Model. Once it is answered
      // there is no key to name, so the dialog goes at once instead of
      // fading out with another title.
      AlertDialog(h, {
        props: { open: model.revoking !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => KeysSectionMessage.CancelledRevoke(),
          Settled: () => undefined,
        },
        view: (alertDialog) =>
          h.div.children(
            alertDialog.portal(h.dialog)?.children(
              AlertDialogBackdrop(h, alertDialog, {
                class: cn("data-[ending-style]:transition-none"),
              }),
              AlertDialogViewport(h, alertDialog).children(
                AlertDialogPopup(h, alertDialog, {
                  size: "sm",
                  class: cn("data-[ending-style]:transition-none"),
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
                      onPress: KeysSectionMessage.ClickedConfirmRevoke(),
                    }).children("Revoke key"),
                  ),
                ),
              ),
            ),
          ),
      }),
    );
  },
});

export const KeysSection = KeysSectionNoDeps.pipe(
  Component.provide([ListKeys.layer, IssueKey.layer, RevokeKey.layer]),
);
