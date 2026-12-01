/**
 * The Passkeys section of Settings: the signed-in person's own passkeys,
 * which sign them in beside their password, in every workspace they are
 * in. They are listed with their names and when each was added; a new one
 * is added with an optional name, and one is renamed, or removed after a
 * question that says the password still works.
 *
 * Settings shows this only where the deployment offers passkeys. A browser
 * that cannot make one is not offered to add one, and is not told why: it
 * still lists and removes those made elsewhere.
 *
 * Adding one is a sheet of the browser's, between two calls of the
 * sign-in system's, all in one Command (`AddPasskey`), so what the browser
 * made never reaches a message or the Model. The sign-in system adds a
 * passkey only to a session made within the last day; an older one is
 * asked to sign in again, by signing out here, which leaves them at this
 * address, so they are back here once they are in.
 */
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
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
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { Section, SectionHeader } from "#ui/page";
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
import { failureOf, Problem } from "../../components/Parts.ts";
import { field } from "../../domain/Form.ts";
import {
  addEnded,
  chosenName,
  explained,
  nameLimit,
  nameOf,
  needsFreshSession,
  type Passkey,
  passkeyRefusal,
  reach,
} from "../../domain/Passkey.ts";
import { GetPasskeySupport } from "../../queries/GetPasskeySupport.ts";
import { ListPasskeys } from "../../queries/ListPasskeys.ts";
import { PasskeysTag, SessionTag } from "../../queries/tags.ts";
import { SignIn } from "../../services/SignIn.ts";
import { WebAuthn } from "../../services/WebAuthn.ts";
import { badName, FormProblem, isDisplayName } from "./NameForm.ts";

export const PasskeysSectionMessage = UiSchema.TaggedEnum({
  SubmittedAddForm: { name: Schema.String },
  SucceededAddPasskey: { name: Schema.String },
  /**
   * No passkey was added. `message` is `null` when there is nothing to
   * say: the person closed the browser's sheet.
   */
  FailedAddPasskey: { message: Schema.NullOr(Schema.String) },
  /** The session is too old to add a passkey with. */
  FailedAddPasskeyStaleSession: {},
  ClickedSignInAgain: {},
  FailedSignOut: {},
  ClickedRename: { id: Schema.String },
  CancelledRename: {},
  SubmittedRename: { name: Schema.String },
  CompletedRenamePasskey: { message: Schema.NullOr(Schema.String) },
  ClickedRemove: { id: Schema.String },
  CancelledRemove: {},
  ClickedConfirmRemove: {},
  CompletedRemovePasskey: { message: Schema.NullOr(Schema.String) },
});

/**
 * Adds a passkey: the options from the sign-in system, the browser's sheet
 * that makes it, and what it made sent back under `name`.
 */
export class AddPasskey extends Command.Service<AddPasskey>()(
  "passkeys/AddPasskey",
  {
    args: { name: Schema.String },
    success: PasskeysSectionMessage,
    invalidates: () => [PasskeysTag],
  },
) {
  /** The work, given the sign-in system and the browser: a test gives stand-ins. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      const webAuthn = yield* WebAuthn;
      return ({ name }) =>
        signIn.passkeyOptions.pipe(
          Effect.flatMap(webAuthn.register),
          Effect.flatMap((passkey) => signIn.addPasskey({ passkey, name })),
          Effect.match({
            onSuccess: () =>
              PasskeysSectionMessage.SucceededAddPasskey({ name }),
            onFailure: (error) =>
              error._tag === "CeremonyFailed"
                ? PasskeysSectionMessage.FailedAddPasskey({
                    message: addEnded(error.end),
                  })
                : needsFreshSession(error)
                  ? PasskeysSectionMessage.FailedAddPasskeyStaleSession()
                  : PasskeysSectionMessage.FailedAddPasskey({
                      message: passkeyRefusal(error),
                    }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([SignIn.layer, WebAuthn.layer]),
  );
}

export class RenamePasskey extends Command.Service<RenamePasskey>()(
  "passkeys/RenamePasskey",
  {
    args: { id: Schema.String, name: Schema.String },
    success: PasskeysSectionMessage,
    invalidates: () => [PasskeysTag],
  },
) {
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return (input) =>
        signIn.renamePasskey(input).pipe(
          Effect.match({
            onSuccess: () =>
              PasskeysSectionMessage.CompletedRenamePasskey({ message: null }),
            onFailure: (error) =>
              PasskeysSectionMessage.CompletedRenamePasskey({
                message: passkeyRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

export class RemovePasskey extends Command.Service<RemovePasskey>()(
  "passkeys/RemovePasskey",
  {
    args: { id: Schema.String },
    success: PasskeysSectionMessage,
    invalidates: () => [PasskeysTag],
  },
) {
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ id }) =>
        signIn.removePasskey(id).pipe(
          Effect.match({
            onSuccess: () =>
              PasskeysSectionMessage.CompletedRemovePasskey({ message: null }),
            onFailure: (error) =>
              PasskeysSectionMessage.CompletedRemovePasskey({
                message: passkeyRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

/**
 * Signs out, so the person can sign in again with a session new enough to
 * add a passkey. The dashboard then shows the way in at this address.
 */
export class SignOutToSignInAgain extends Command.Service<SignOutToSignInAgain>()(
  "session/SignOutToSignInAgain",
  {
    success: Schema.Union([PasskeysSectionMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => PasskeysSectionMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

/** What Settings says when the session is too old to add a passkey with. */
export const signInAgain = "Sign in again to add a passkey";

export const PasskeysSectionNoDeps = Html.component({
  name: "PasskeysSection",
  props: Schema.Struct({}),
  model: Schema.Struct({
    /**
     * How many passkeys this section has added. The form for the next one
     * is keyed by it, so the name typed for the last one is gone.
     */
    added: Schema.Number,
    /** What the last add, rename or removal said went wrong. */
    error: Schema.NullOr(Schema.String),
    /** The name of the passkey just added, said once. */
    justAdded: Schema.NullOr(Schema.String),
    /** The session is too old to add a passkey: sign in again first. */
    staleSession: Schema.Boolean,
    signOutFailed: Schema.Boolean,
    /** The passkey being renamed, until it is saved or left. */
    renaming: Schema.NullOr(Schema.String),
    /** The passkey a person has asked to remove, until they confirm or cancel. */
    removing: Schema.NullOr(Schema.String),
  }),
  message: PasskeysSectionMessage,
  restore: false,
  queries: {
    passkeys: { query: ListPasskeys, args: () => ({}) },
    support: { query: GetPasskeySupport, args: () => ({}) },
  },
}).make({
  init: () => ({
    added: 0,
    error: null,
    justAdded: null,
    staleSession: false,
    signOutFailed: false,
    renaming: null,
    removing: null,
  }),
  update: {
    SubmittedAddForm: ($, { name }) => {
      const support = $.queries.support;
      if (!AsyncResult.isSuccess(support) || !support.value.supported) {
        return $.model;
      }
      return $.evolve({ error: null, justAdded: null }).run(
        AddPasskey.make({ name: chosenName(name, support.value.device) }),
      );
    },
    SucceededAddPasskey: ($, { name }) =>
      $.evolve({
        added: (count) => count + 1,
        error: null,
        justAdded: name,
        staleSession: false,
      }),
    FailedAddPasskey: ($, { message }) => $.evolve({ error: message }),
    FailedAddPasskeyStaleSession: ($) =>
      $.evolve({ error: null, staleSession: true }),
    ClickedSignInAgain: ($) =>
      $.evolve({ signOutFailed: false }).run(SignOutToSignInAgain.make()),
    FailedSignOut: ($) => $.evolve({ signOutFailed: true }),
    ClickedRename: ($, { id }) =>
      $.evolve({ renaming: id, error: null, justAdded: null }),
    CancelledRename: ($) => $.evolve({ renaming: null }),
    SubmittedRename: ($, { name }) => {
      const trimmed = name.trim();
      if ($.model.renaming === null) return $.model;
      return isDisplayName(trimmed)
        ? $.evolve({ renaming: null, error: null }).run(
            RenamePasskey.make({ id: $.model.renaming, name: trimmed }),
          )
        : $.evolve({ error: badName });
    },
    CompletedRenamePasskey: ($, { message }) => $.evolve({ error: message }),
    ClickedRemove: ($, { id }) =>
      $.evolve({ removing: id, error: null, justAdded: null }),
    CancelledRemove: ($) => $.evolve({ removing: null }),
    ClickedConfirmRemove: ($) =>
      $.model.removing === null
        ? $.model
        : $.evolve({ removing: null }).run(
            RemovePasskey.make({ id: $.model.removing }),
          ),
    CompletedRemovePasskey: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const support = AsyncResult.isSuccess(h.queries.support)
      ? h.queries.support.value
      : undefined;
    const canAdd = support?.supported === true;
    const adding = h.isRunning(AddPasskey);
    const passkeys = AsyncResult.isSuccess(h.queries.passkeys)
      ? h.queries.passkeys.value
      : [];
    const removing = passkeys.find((passkey) => passkey.id === model.removing);

    const nameCell = (passkey: Passkey) =>
      model.renaming === passkey.id
        ? h.form
            .key(`rename:${passkey.id}`)
            .attr("data-slot", "rename-form")
            .class(cn("flex max-w-90 gap-2"))
            .on("submit", ({ entries }) =>
              PasskeysSectionMessage.SubmittedRename({
                name: field(entries, "name"),
              }),
            )
            .children(
              h.input
                .class(
                  inputVariants({ size: "sm", class: cn("min-w-0 flex-1") }),
                )
                .attrs({
                  name: "name",
                  type: "text",
                  value: nameOf(passkey),
                  "aria-label": "New name of the passkey",
                  maxlength: String(nameLimit),
                  autocomplete: "off",
                  required: "",
                }),
              Button(h, {
                size: "sm",
                props: { type: "submit" },
              }).children("Save"),
              Button(h, {
                variant: "ghost",
                size: "sm",
                onPress: PasskeysSectionMessage.CancelledRename(),
              }).children("Cancel"),
            )
        : h.span.class(cn("font-medium")).children(nameOf(passkey));

    const row = (passkey: Passkey) => {
      const kind = reach(passkey);
      return TableRow(h)
        .key(passkey.id)
        .children(
          TableCell(h).children(nameCell(passkey)),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(kind ?? ""),
          TableCell(h, { class: cn("text-muted-foreground") }).children(
            `Added ${Format.day(passkey.createdAt)}`,
          ),
          TableCell(h, { align: "end" }).children(
            model.renaming !== passkey.id &&
              h.div.class(cn("flex justify-end gap-2")).children(
                Button(h, {
                  variant: "ghost",
                  size: "sm",
                  onPress: PasskeysSectionMessage.ClickedRename({
                    id: passkey.id,
                  }),
                }).children(
                  "Rename",
                  h.span.class(cn("sr-only")).children(` ${nameOf(passkey)}`),
                ),
                Button(h, {
                  variant: "outline",
                  size: "sm",
                  onPress: PasskeysSectionMessage.ClickedRemove({
                    id: passkey.id,
                  }),
                }).children(
                  "Remove",
                  h.span.class(cn("sr-only")).children(` ${nameOf(passkey)}`),
                ),
              ),
          ),
        );
    };

    return Section(h).children(
      SectionHeader(h, {
        title: "Passkeys",
        description: `Yours alone, in every workspace you are in. ${explained}`,
      }),
      model.staleSession &&
        Banner(h, {
          variant: "warning",
          class: cn("flex-nowrap items-start gap-4 px-4 py-3.5"),
        })
          .attr("role", "status")
          .children(
            h.div.class(cn("min-w-0 flex-1")).children(
              h.strong.class(cn("font-medium")).children(signInAgain),
              h.p
                .class(cn("mt-0.5 text-muted-foreground"))
                .children(
                  "A passkey is added only within a day of signing in. Sign in again, and you will be brought back here.",
                ),
              model.signOutFailed &&
                Hint(h, { tone: "destructive", class: cn("mt-1") })
                  .attr("role", "alert")
                  .children("Signing out did not work. Try again."),
            ),
            Button(h, {
              variant: "outline",
              size: "sm",
              loading: h.isRunning(SignOutToSignInAgain),
              onPress: PasskeysSectionMessage.ClickedSignInAgain(),
            }).children("Sign in again"),
          ),
      model.justAdded !== null &&
        Banner(h, { variant: "success" })
          .attr("role", "status")
          .children(
            `"${model.justAdded}" was added. You can sign in with it from now on.`,
          ),
      canAdd &&
        h.form
          // A new form once a passkey is added, so the name typed for it is gone.
          .key(`new-passkey:${model.added}`)
          .attr("data-slot", "new-passkey-form")
          .class(cn("mb-1.5 flex max-w-130 gap-2"))
          .on("submit", ({ entries }) =>
            PasskeysSectionMessage.SubmittedAddForm({
              name: field(entries, "name"),
            }),
          )
          .children(
            h.input
              .class(inputVariants({ class: cn("min-w-0 flex-1") }))
              .attrs({
                name: "name",
                type: "text",
                placeholder: support.device,
                "aria-label": "Name of the new passkey",
                maxlength: String(nameLimit),
                autocomplete: "off",
              }),
            Button(h, { loading: adding, props: { type: "submit" } }).children(
              adding ? "Waiting for your passkey…" : "Add a passkey",
            ),
          ),
      canAdd &&
        Hint(h, { class: cn("mb-3") }).children(
          `Name it for where it lives, or leave the name empty and it is called "${support.device}".`,
        ),
      FormProblem(h, model.error),
      TableFrame(h).children(
        AsyncResult.match(h.queries.passkeys, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            value.length === 0
              ? State(h, {
                  title: "No passkeys",
                  text: canAdd
                    ? "Add one to sign in without typing your password."
                    : "Passkeys you add in a browser that can make them are listed here.",
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Name"),
                      TableHead(h, { hideBelow: "sm" }).children("Kind"),
                      TableHead(h).children("Added"),
                      TableHead(h, { align: "end" }).children(
                        h.span.class(cn("sr-only")).children("Actions"),
                      ),
                    ),
                  ),
                  TableBody(h).children(value.map(row)),
                ),
        }),
      ),
      // The question is asked of the passkey in the Model. Once it is
      // answered there is nothing to name, so the dialog goes at once.
      AlertDialog(h, {
        props: { open: model.removing !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => PasskeysSectionMessage.CancelledRemove(),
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
                      `Remove "${removing === undefined ? "this passkey" : nameOf(removing)}"?`,
                    ),
                    AlertDialogDescription(h, alertDialog).children(
                      "It will no longer sign you in. Your password still works, and so do your other passkeys. The device keeps its copy until you delete it there.",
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
                      onPress: PasskeysSectionMessage.ClickedConfirmRemove(),
                    }).children("Remove passkey"),
                  ),
                ),
              ),
            ),
          ),
      }),
    );
  },
});

export const PasskeysSection = PasskeysSectionNoDeps.pipe(
  Component.provide([
    ListPasskeys.layer,
    GetPasskeySupport.layer,
    AddPasskey.layer,
    RenamePasskey.layer,
    RemovePasskey.layer,
    SignOutToSignInAgain.layer,
  ]),
);
