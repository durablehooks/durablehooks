/**
 * The Sign-up screen: the addresses that may create an account. Sign-up is
 * closed to everyone else.
 *
 * An address is allowed in one of two ways. The deployment's list
 * (`DURABLEHOOKS_SIGNUP_ALLOWLIST`) only a deploy changes, so those are
 * marked and cannot be removed here. An operator can add one here, with no
 * deploy, and take it back. Taking one back stops new sign-ups only: an
 * account already made with it is untouched, and the question says so.
 * An operator's own address may sign up as well, whatever this screen
 * lists; the operators' list is kept in Cloudflare, and shown on the
 * Operators screen.
 *
 * On a deployment that sends mail (`GetSignUpMailing`), an address an
 * operator adds is mailed a link to the dashboard's sign-up, and the
 * screen says whether that mail went: sent, held back (the address had
 * its mails for the hour), failed, or none due (it had been added
 * before). Each address an operator added can be mailed again, after the
 * question every change asks. Where no mail is sent, the screen is as it
 * always was.
 */
import {
  type AllowedAddress,
  EmailAddress,
} from "@durablehooks/tenancy/domain/AllowedAddress";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { Page, PageHeader } from "#ui/page";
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
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  maxReasonLength,
  ReasonDialog,
  reasonOf,
} from "../../components/ReasonDialog.ts";
import { GetSignUpMailing } from "../../queries/GetSignUpMailing.ts";
import { ListAllowedAddresses } from "../../queries/ListAllowedAddresses.ts";
import { AllowlistTag, LogTag } from "../../queries/tags.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

/**
 * Whether the mail to an address just allowed went: `null` when none was
 * due, because no mail is sent here or the address had been added before.
 */
const AllowMail = Schema.NullOr(Schema.Literals(["sent", "held", "failed"]));
type AllowMail = typeof AllowMail.Type;

export const SignUpPageMessage = UiSchema.TaggedEnum({
  SubmittedAllowForm: {
    email: Schema.String,
    reason: Schema.optional(Schema.String),
  },
  SucceededAllowAddress: { email: Schema.String, mail: AllowMail },
  FailedAllowAddress: { message: Schema.String },
  ClickedRemove: { email: Schema.String },
  CancelledRemove: {},
  SubmittedRemoveForm: { reason: Schema.optional(Schema.String) },
  SucceededDisallowAddress: { email: Schema.String },
  FailedDisallowAddress: { message: Schema.String },
  ClickedMailAgain: { email: Schema.String },
  CancelledMailAgain: {},
  SubmittedMailAgainForm: { reason: Schema.optional(Schema.String) },
  SucceededInviteAgain: { email: Schema.String },
  FailedInviteAgain: { message: Schema.String },
  ClickedDismissNotice: {},
});

/**
 * What adding an address says. Where mail is sent, it says whether the
 * mail with a link to sign up went; where it is not, it says what it
 * always said.
 */
export const allowedNotice = (
  email: string,
  mail: AllowMail,
  mailing: boolean,
): { readonly tone: "success" | "warning"; readonly text: string } => {
  const allowed = `${email} can now create an account.`;
  switch (mail) {
    case "sent":
      return {
        tone: "success",
        text: `${allowed} A mail with a link to sign up was sent to it.`,
      };
    case "held":
      return {
        tone: "warning",
        text: `${allowed} No mail was sent: the address was already mailed three times this hour. Send it again later.`,
      };
    case "failed":
      return {
        tone: "warning",
        text: `${allowed} The mail with a link to sign up could not be sent: send it again in a moment.`,
      };
    case null:
      return {
        tone: "success",
        text: mailing
          ? `${allowed} It had been added before, so no mail was sent: send it again from the list if it is wanted.`
          : allowed,
      };
  }
};

/**
 * Why the mail was not sent again, in words an operator can act on. The
 * contract's errors for it are not the control plane's usual ones, so each
 * is said here.
 */
export const mailAgainRefusal = (error: unknown): string => {
  if (Predicate.isTagged(error, "MailOff")) {
    return "This deployment sends no mail, so there is nothing to send.";
  }
  if (
    Predicate.isTagged(error, "MailNotSent") &&
    Predicate.hasProperty(error, "reason") &&
    typeof error.reason === "string"
  ) {
    return `The mail could not be sent (${error.reason}). Try again in a moment.`;
  }
  if (
    Predicate.isTagged(error, "InvitedRecently") &&
    Predicate.hasProperty(error, "message") &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return Failure.from(error).message;
};

const isEmail = Schema.is(EmailAddress);

export class AllowAddress extends Command.Service<AllowAddress>()(
  "signUp/AllowAddress",
  {
    args: { email: EmailAddress, reason: Schema.optional(Schema.String) },
    success: SignUpPageMessage,
    invalidates: () => [AllowlistTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ email, reason }) =>
        api.signUp.allow({ payload: { email, reason } }).pipe(
          Effect.match({
            onSuccess: (allowed) =>
              SignUpPageMessage.SucceededAllowAddress({
                email: allowed.email,
                mail: allowed.mail,
              }),
            onFailure: (error) =>
              SignUpPageMessage.FailedAllowAddress({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

export class DisallowAddress extends Command.Service<DisallowAddress>()(
  "signUp/DisallowAddress",
  {
    args: { email: EmailAddress, reason: Schema.optional(Schema.String) },
    success: SignUpPageMessage,
    invalidates: () => [AllowlistTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ email, reason }) =>
        api.signUp.disallow({ payload: { email, reason } }).pipe(
          Effect.match({
            onSuccess: () =>
              SignUpPageMessage.SucceededDisallowAddress({ email }),
            onFailure: (error) =>
              SignUpPageMessage.FailedDisallowAddress({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

export class InviteAgain extends Command.Service<InviteAgain>()(
  "signUp/InviteAgain",
  {
    args: { email: EmailAddress, reason: Schema.optional(Schema.String) },
    success: SignUpPageMessage,
    invalidates: () => [LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ email, reason }) =>
        api.signUp.inviteAgain({ payload: { email, reason } }).pipe(
          Effect.match({
            onSuccess: () => SignUpPageMessage.SucceededInviteAgain({ email }),
            onFailure: (error) =>
              SignUpPageMessage.FailedInviteAgain({
                message: mailAgainRefusal(error),
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** What the screen last did, said once above the list. */
const Notice = Schema.Struct({
  tone: Schema.Literals(["success", "warning", "default"]),
  text: Schema.String,
});

export const SignUpPageNoDeps = Html.component({
  name: "SignUpPage",
  props: Schema.Struct({ now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /**
     * How many addresses this screen has allowed. The form for the next is
     * keyed by it, so what was typed for the last one is gone.
     */
    allowed: Schema.Number,
    allowError: Schema.NullOr(Schema.String),
    /** The address the operator has asked to remove, until they answer. */
    removing: Schema.NullOr(Schema.String),
    removeError: Schema.NullOr(Schema.String),
    /** The address the operator has asked to mail again, until they answer. */
    mailing: Schema.NullOr(Schema.String),
    mailError: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Notice),
  }),
  message: SignUpPageMessage,
  queries: {
    addresses: { query: ListAllowedAddresses, args: () => ({}) },
    mailing: { query: GetSignUpMailing, args: () => ({}) },
  },
}).make({
  init: () => ({
    allowed: 0,
    allowError: null,
    removing: null,
    removeError: null,
    mailing: null,
    mailError: null,
    notice: null,
  }),
  update: {
    SubmittedAllowForm: ($, { email, reason }) => {
      const address = email.trim();
      if (!isEmail(address)) {
        return $.evolve({
          allowError: "Give one email address, such as name@example.test.",
        });
      }
      const why = reason?.trim();
      if (why !== undefined && why.length > maxReasonLength) {
        return $.evolve({
          allowError: `A reason is at most ${maxReasonLength} characters.`,
        });
      }
      return $.evolve({ allowError: null, notice: null }).run(
        AllowAddress.make({
          email: address,
          reason: why === "" ? undefined : why,
        }),
      );
    },
    SucceededAllowAddress: ($, { email, mail }) =>
      $.evolve({
        allowed: (n) => n + 1,
        allowError: null,
        notice: allowedNotice(
          email,
          mail,
          AsyncResult.isSuccess($.queries.mailing) &&
            $.queries.mailing.value.mail,
        ),
      }),
    FailedAllowAddress: ($, { message }) => $.evolve({ allowError: message }),
    ClickedRemove: ($, { email }) =>
      $.evolve({ removing: email, removeError: null }),
    CancelledRemove: ($) => $.evolve({ removing: null, removeError: null }),
    SubmittedRemoveForm: ($, { reason }) => {
      const email = $.model.removing;
      return email === null || !isEmail(email)
        ? $.model
        : $.evolve({ removeError: null }).run(
            DisallowAddress.make({ email, reason }),
          );
    },
    SucceededDisallowAddress: ($, { email }) =>
      $.evolve({
        removing: null,
        notice: {
          tone: "default",
          text: `${email} can no longer create an account, unless it is an operator's. Any account already made with it is unchanged.`,
        },
      }),
    // The question stays open, with what went wrong under the field.
    FailedDisallowAddress: ($, { message }) =>
      $.evolve({ removeError: message }),
    ClickedMailAgain: ($, { email }) =>
      $.evolve({ mailing: email, mailError: null }),
    CancelledMailAgain: ($) => $.evolve({ mailing: null, mailError: null }),
    SubmittedMailAgainForm: ($, { reason }) => {
      const email = $.model.mailing;
      return email === null || !isEmail(email)
        ? $.model
        : $.evolve({ mailError: null }).run(
            InviteAgain.make({ email, reason }),
          );
    },
    SucceededInviteAgain: ($, { email }) =>
      $.evolve({
        mailing: null,
        notice: {
          tone: "success",
          text: `The mail with a link to sign up was sent to ${email} again.`,
        },
      }),
    // The question stays open, with what went wrong under the field.
    FailedInviteAgain: ($, { message }) => $.evolve({ mailError: message }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null }),
  },
  head: () => [Head.title("Sign-up")],
  view: (h, model) => {
    const { now } = h.props;
    // Mail can be sent again only where mail is sent at all.
    const mailing =
      AsyncResult.isSuccess(h.queries.mailing) && h.queries.mailing.value.mail;

    const row = (address: AllowedAddress) => {
      // Only an operator's addition can be taken back here; an address the
      // deployment lists stays allowed whatever is removed.
      const removable = !address.configured && address.added !== null;
      return TableRow(h)
        .key(address.email)
        .children(
          // Who allowed it goes under the address, so a phone shows it too.
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div
                .class(cn("flex min-w-0 items-center gap-1.5"))
                .children(
                  h.span
                    .class(cn("truncate font-medium"))
                    .attr("title", address.email)
                    .children(address.email),
                  address.configured &&
                    Badge(h)
                      .attr("title", "On DURABLEHOOKS_SIGNUP_ALLOWLIST")
                      .children("Deployment"),
                ),
              address.added !== null &&
                h.div
                  .class(cn("truncate text-xs text-muted-foreground"))
                  .attr("title", Format.moment(address.added.at))
                  .children(
                    `Added by ${address.added.by.email}, ${Format.ago(now, address.added.at)}`,
                  ),
            ),
          ),
          TableCell(h, { align: "end", class: cn("w-0 py-1.5") }).children(
            removable
              ? h.div
                  .class(
                    cn(
                      "flex justify-end gap-1.5 max-sm:flex-col max-sm:items-end",
                    ),
                  )
                  .children(
                    mailing &&
                      Button(h, {
                        variant: "outline",
                        size: "sm",
                        onPress: SignUpPageMessage.ClickedMailAgain({
                          email: address.email,
                        }),
                      })
                        .attr(
                          "aria-label",
                          `Send the mail to ${address.email} again`,
                        )
                        .children("Send the mail again"),
                    Button(h, {
                      variant: "outline",
                      size: "sm",
                      onPress: SignUpPageMessage.ClickedRemove({
                        email: address.email,
                      }),
                    })
                      .attr("aria-label", `Remove ${address.email}`)
                      .children("Remove"),
                  )
              : h.span
                  .class(cn("text-xs text-faint-foreground"))
                  .attr(
                    "title",
                    "On the deployment's list, which only a deploy changes.",
                  )
                  .children("Set by deploy"),
          ),
        );
    };

    // A list, so the whole width, as every list is; the form to add to it
    // stays as wide as a form reads well.
    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Sign-up",
        description:
          "Who may create an account. Everyone else is told sign-up is closed.",
      }),
      model.notice !== null &&
        Banner(h, {
          variant: model.notice.tone,
          class: cn("flex-nowrap justify-between"),
        })
          .attr("role", "status")
          .children(
            h.span.class(cn("min-w-0")).children(model.notice.text),
            Button(h, {
              variant: "ghost",
              size: "sm",
              onPress: SignUpPageMessage.ClickedDismissNotice(),
            }).children("Dismiss"),
          ),
      h.form
        // A new form once an address is added, so what was typed is gone.
        .key(`allow:${model.allowed}`)
        .attr("data-slot", "allow-form")
        .attr("aria-label", "Allow an address to sign up")
        .class(cn("mb-3 flex max-w-3xl flex-wrap gap-2"))
        .on("submit", ({ entries }) =>
          SignUpPageMessage.SubmittedAllowForm({
            email: entries.find(([name]) => name === "email")?.[1] ?? "",
            reason: reasonOf(entries),
          }),
        )
        .children(
          h.input
            .class(inputVariants({ class: cn("min-w-56 flex-1 basis-64") }))
            .attrs({
              name: "email",
              type: "email",
              placeholder: "Email address",
              "aria-label": "Email address to allow",
              autocomplete: "off",
              spellcheck: "false",
              maxlength: "128",
              required: "",
            }),
          h.input
            .class(inputVariants({ class: cn("min-w-56 flex-2 basis-64") }))
            .attrs({
              name: "reason",
              type: "text",
              placeholder: "Reason, for the log (optional)",
              "aria-label": "Reason, for the log",
              autocomplete: "off",
              maxlength: String(maxReasonLength),
            }),
          Button(h, {
            loading: h.isRunning(AllowAddress),
            props: { type: "submit" },
          }).children(
            h.isRunning(AllowAddress) ? "Allowing…" : "Allow address",
          ),
        ),
      model.allowError !== null &&
        Hint(h, { tone: "destructive", class: cn("mb-3") })
          .attr("role", "alert")
          .children(model.allowError),
      TableFrame(h).children(
        AsyncResult.match(h.queries.addresses, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            value.length === 0
              ? State(h, {
                  title: "Nobody may sign up",
                  text: "No address is on the deployment's list, and none has been added here, so only an operator's own address may sign up. Add one above to let that person create an account.",
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Address"),
                      TableHead(h, { align: "end" }).children(
                        h.span.class(cn("sr-only")).children("Remove"),
                      ),
                    ),
                  ),
                  TableBody(h).children(value.map(row)),
                ),
        }),
      ),
      ReasonDialog(h, {
        key: "remove",
        open: model.removing !== null,
        title: `Stop ${model.removing ?? "this address"} from signing up?`,
        description:
          "No new account can be made with this address, unless it is an operator's, which may always sign up. An account already made with it is not affected: to stop that person, disable their account.",
        confirm: "Stop sign-up",
        reason: "optional",
        destructive: true,
        busy: h.isRunning(DisallowAddress),
        error: model.removeError,
        onSubmit: (reason) => SignUpPageMessage.SubmittedRemoveForm({ reason }),
        onCancel: SignUpPageMessage.CancelledRemove(),
      }),
      ReasonDialog(h, {
        key: "mail-again",
        open: model.mailing !== null,
        title: `Mail ${model.mailing ?? "this address"} again?`,
        description:
          "It is sent the link to sign up on the dashboard again, as when it was added. At most three such mails go to one address in an hour.",
        confirm: "Send the mail",
        reason: "optional",
        busy: h.isRunning(InviteAgain),
        error: model.mailError,
        onSubmit: (reason) =>
          SignUpPageMessage.SubmittedMailAgainForm({ reason }),
        onCancel: SignUpPageMessage.CancelledMailAgain(),
      }),
    );
  },
});

export const SignUpPage = SignUpPageNoDeps.pipe(
  Component.provide([
    ListAllowedAddresses.layer,
    GetSignUpMailing.layer,
    AllowAddress.layer,
    DisallowAddress.layer,
    InviteAgain.layer,
  ]),
);
