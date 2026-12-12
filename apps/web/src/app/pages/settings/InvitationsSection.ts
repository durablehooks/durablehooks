/**
 * Inviting people into a workspace, in Settings' Members section: the form
 * that invites an address with a role, and under the members (which the
 * section is given to place, in its `members` slot) the invitations still
 * pending, each of which can be sent again or revoked, after a question,
 * by someone who may give its role.
 *
 * Only someone whose role may invite is shown this, and only on a
 * deployment that sends mail: Settings decides (`SettingsPage.ts`). The
 * roles offered are those they may give, none above their own; the server
 * holds to the same rules whatever is sent.
 *
 * Every answer is said in words: the mail went, or the invitation stands
 * and its mail could not be sent (send it again); already a member;
 * invited a moment ago; too many invitations from here.
 */
import { EmailAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import {
  InvitationId,
  MailSent,
  type PendingInvitation,
} from "@durablehooks/tenancy/domain/Invitation";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import {
  mayGive,
  WorkspaceRole,
} from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Predicate, Schema } from "effect";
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
import { InfoTip } from "#ui/tooltip";
import { failureOf, Problem } from "../../components/Parts.ts";
import { field } from "../../domain/Form.ts";
import { givable, roleName, sent } from "../../domain/Invitations.ts";
import { ListInvitations } from "../../queries/ListInvitations.ts";
import { InvitationsTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { FormProblem } from "./NameForm.ts";

const isEmail = Schema.is(EmailAddress);
const isRole = Schema.is(WorkspaceRole);

/** The refusals the API words itself, which a person can act on as they are. */
const worded = new Set([
  "AlreadyMember",
  "AddressNotInvitable",
  "InvitedMeanwhile",
  "InvitedRecently",
  "TooManyRequests",
  "InvitationNotFound",
  "MailOff",
]);

/**
 * Why inviting, sending again or revoking did not happen, in words a
 * person can act on: the API's own for what it words (already a member,
 * invited a moment ago, too many invitations from here, not yours to
 * give), and the dashboard's for anything else.
 */
export const refusal = (error: unknown): string =>
  Predicate.hasProperty(error, "_tag") &&
  typeof error._tag === "string" &&
  worded.has(error._tag) &&
  Predicate.hasProperty(error, "message") &&
  typeof error.message === "string" &&
  error.message !== ""
    ? error.message
    : Failure.from(error).message;

export const InvitationsSectionMessage = UiSchema.TaggedEnum({
  SubmittedInviteForm: { email: Schema.String, role: Schema.String },
  SucceededInvite: { email: Schema.String, mail: MailSent },
  FailedInvite: { message: Schema.String },
  ClickedSendAgain: { invitationId: InvitationId },
  SucceededSendAgain: { email: Schema.String, mail: MailSent },
  FailedSendAgain: { message: Schema.String },
  ClickedRevoke: { invitationId: InvitationId },
  CancelledRevoke: {},
  ClickedConfirmRevoke: {},
  SucceededRevoke: { email: Schema.String },
  FailedRevoke: { message: Schema.String },
  ClickedDismissNotice: {},
});

export class InviteMember extends Command.Service<InviteMember>()(
  "invitations/InviteMember",
  {
    args: {
      workspaceId: WorkspaceId,
      email: EmailAddress,
      role: WorkspaceRole,
    },
    success: InvitationsSectionMessage,
    invalidates: () => [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, email, role }) =>
        api.invitations
          .invite({ params: { workspaceId }, payload: { email, role } })
          .pipe(
            Effect.match({
              onSuccess: ({ invitation, mail }) =>
                InvitationsSectionMessage.SucceededInvite({
                  email: invitation.email,
                  mail,
                }),
              onFailure: (error) =>
                InvitationsSectionMessage.FailedInvite({
                  message: refusal(error),
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class SendInvitationAgain extends Command.Service<SendInvitationAgain>()(
  "invitations/SendInvitationAgain",
  {
    args: { workspaceId: WorkspaceId, invitationId: InvitationId },
    success: InvitationsSectionMessage,
    invalidates: () => [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.invitations.sendAgain({ params }).pipe(
          Effect.match({
            onSuccess: ({ invitation, mail }) =>
              InvitationsSectionMessage.SucceededSendAgain({
                email: invitation.email,
                mail,
              }),
            onFailure: (error) =>
              InvitationsSectionMessage.FailedSendAgain({
                message: refusal(error),
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class RevokeInvitation extends Command.Service<RevokeInvitation>()(
  "invitations/RevokeInvitation",
  {
    args: {
      workspaceId: WorkspaceId,
      invitationId: InvitationId,
      email: Schema.String,
    },
    success: InvitationsSectionMessage,
    invalidates: () => [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, invitationId, email }) =>
        api.invitations.revoke({ params: { workspaceId, invitationId } }).pipe(
          Effect.match({
            onSuccess: () =>
              InvitationsSectionMessage.SucceededRevoke({ email }),
            onFailure: (error) =>
              InvitationsSectionMessage.FailedRevoke({
                message: refusal(error),
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** What the section last did, said once above the form. */
const Notice = Schema.Struct({
  tone: Schema.Literals(["success", "warning", "default"]),
  text: Schema.String,
});

export const InvitationsSectionNoDeps = Html.component({
  name: "InvitationsSection",
  props: Schema.Struct({
    workspaceId: WorkspaceId,
    /** The role of whoever is looking, which says what they may give. */
    role: WorkspaceRole,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    /**
     * How many invitations this section has made. The form for the next
     * one is keyed by it, so the address typed for the last one is gone.
     */
    invited: Schema.Number,
    inviteError: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Notice),
    /** The invitation a person has asked to revoke, until they answer. */
    revoking: Schema.NullOr(InvitationId),
  }),
  message: InvitationsSectionMessage,
  slots: ["members"],
  queries: {
    pending: {
      query: ListInvitations,
      args: ({ props }) => ({ workspaceId: props.workspaceId }),
    },
  },
}).make({
  init: () => ({ invited: 0, inviteError: null, notice: null, revoking: null }),
  update: {
    SubmittedInviteForm: ($, { email, role }) => {
      const address = email.trim();
      if (!isEmail(address)) {
        return $.evolve({
          inviteError: "Enter one email address.",
        });
      }
      if (!isRole(role) || !mayGive($.props.role, role)) {
        return $.evolve({
          inviteError: "Choose a role no higher than your own.",
        });
      }
      return $.evolve({ inviteError: null, notice: null }).run(
        InviteMember.make({
          workspaceId: $.props.workspaceId,
          email: address,
          role,
        }),
      );
    },
    SucceededInvite: ($, { email, mail }) =>
      $.evolve({
        invited: (n) => n + 1,
        inviteError: null,
        notice: sent(email, mail, false),
      }),
    FailedInvite: ($, { message }) => $.evolve({ inviteError: message }),
    ClickedSendAgain: ($, { invitationId }) =>
      $.evolve({ notice: null }).run(
        SendInvitationAgain.make({
          workspaceId: $.props.workspaceId,
          invitationId,
        }),
      ),
    SucceededSendAgain: ($, { email, mail }) =>
      $.evolve({ notice: sent(email, mail, true) }),
    FailedSendAgain: ($, { message }) =>
      $.evolve({ notice: { tone: "warning", text: message } }),
    ClickedRevoke: ($, { invitationId }) =>
      $.evolve({ revoking: invitationId }),
    CancelledRevoke: ($) => $.evolve({ revoking: null }),
    ClickedConfirmRevoke: ($) => {
      const id = $.model.revoking;
      const pending = $.queries.pending;
      const invitation = AsyncResult.isSuccess(pending)
        ? pending.value.find((each) => each.id === id)
        : undefined;
      return id === null
        ? $.model
        : $.evolve({ revoking: null, notice: null }).run(
            RevokeInvitation.make({
              workspaceId: $.props.workspaceId,
              invitationId: id,
              email: invitation?.email ?? "the address",
            }),
          );
    },
    SucceededRevoke: ($, { email }) =>
      $.evolve({
        notice: {
          tone: "default",
          text: `Invitation to ${email} revoked`,
        },
      }),
    FailedRevoke: ($, { message }) =>
      $.evolve({ notice: { tone: "warning", text: message } }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null }),
  },
  view: (h, model) => {
    const { role, now } = h.props;
    const choices = givable(role);
    const inviting = h.isRunning(InviteMember);
    const sendingAgain = h.isRunning(SendInvitationAgain);
    const revokingNow = h.isRunning(RevokeInvitation);

    const row = (invitation: PendingInvitation) =>
      TableRow(h)
        .key(invitation.id)
        .children(
          // Who invited them, and as what, under the address, so a phone
          // shows it too.
          TableCell(h, { class: cn("py-2") }).children(
            h.div
              .class(cn("min-w-0 leading-snug"))
              .children(
                h.div
                  .class(cn("truncate font-medium"))
                  .attr("title", invitation.email)
                  .children(invitation.email),
                h.div
                  .class(cn("truncate text-xs text-muted-foreground"))
                  .children(
                    `${roleName[invitation.role]}, invited by ${invitation.invitedBy.name.trim() === "" ? invitation.invitedBy.email : invitation.invitedBy.name}`,
                  ),
              ),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(invitation.expiresAt))
            .children(`in ${Format.between(now, invitation.expiresAt)}`),
          TableCell(h, { align: "end", class: cn("w-0 py-1.5") }).children(
            // Only someone who may give its role may act on an invitation.
            // The server lists no other, and refuses one asked about.
            mayGive(role, invitation.role) &&
              h.div
                .class(
                  cn(
                    "flex justify-end gap-1.5 max-sm:flex-col max-sm:items-end",
                  ),
                )
                .children(
                  Button(h, {
                    variant: "outline",
                    size: "sm",
                    props: { disabled: sendingAgain },
                    onPress: InvitationsSectionMessage.ClickedSendAgain({
                      invitationId: invitation.id,
                    }),
                  })
                    .attr(
                      "aria-label",
                      `Send the invitation to ${invitation.email} again`,
                    )
                    .children("Send again"),
                  Button(h, {
                    variant: "outline",
                    size: "sm",
                    props: { disabled: revokingNow },
                    onPress: InvitationsSectionMessage.ClickedRevoke({
                      invitationId: invitation.id,
                    }),
                  })
                    .attr(
                      "aria-label",
                      `Revoke the invitation to ${invitation.email}`,
                    )
                    .children("Revoke"),
                ),
          ),
        );

    const revoking =
      model.revoking !== null && AsyncResult.isSuccess(h.queries.pending)
        ? h.queries.pending.value.find((each) => each.id === model.revoking)
        : undefined;

    return h.div.children(
      model.notice !== null &&
        Banner(h, {
          variant: model.notice.tone,
          class: cn("flex-nowrap justify-between"),
        })
          .attr("role", "status")
          .attr("data-slot", "invitation-notice")
          .children(
            h.span.class(cn("min-w-0")).children(model.notice.text),
            Button(h, {
              variant: "ghost",
              size: "sm",
              onPress: InvitationsSectionMessage.ClickedDismissNotice(),
            }).children("Dismiss"),
          ),
      h.form
        // A new form once someone is invited, so the address typed is gone.
        .key(`invite:${model.invited}`)
        .attr("data-slot", "invite-form")
        .attr("aria-label", "Invite a member")
        .class(cn("mb-3 flex flex-wrap gap-2"))
        .on("submit", ({ entries }) =>
          InvitationsSectionMessage.SubmittedInviteForm({
            email: field(entries, "email"),
            role: field(entries, "role"),
          }),
        )
        .children(
          h.input
            .class(inputVariants({ class: cn("min-w-48 flex-1 basis-56") }))
            .attrs({
              name: "email",
              type: "email",
              placeholder: "name@company.com",
              "aria-label": "Email address to invite",
              autocomplete: "off",
              spellcheck: "false",
              maxlength: "128",
              required: "",
            }),
          h.select
            .class(inputVariants({ class: cn("w-auto pr-2") }))
            .attrs({ name: "role", "aria-label": "Role" })
            .children(
              choices.map((choice) =>
                h.option
                  .key(choice)
                  .attrs({
                    value: choice,
                    selected: choice === "member" ? "" : undefined,
                  })
                  .children(roleName[choice]),
              ),
            ),
          Button(h, { loading: inviting, props: { type: "submit" } }).children(
            inviting ? "Inviting…" : "Invite",
          ),
        ),
      FormProblem(h, model.inviteError),
      h.slots.members,
      Section(h).children(
        SectionHeader(h, { title: "Pending invitations" }),
        TableFrame(h).children(
          AsyncResult.match(h.queries.pending, {
            onInitial: () => Loading(h, { shape: "table" }),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value }) =>
              value.length === 0
                ? State(h, { title: "No pending invitations" })
                : Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Invited"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children(
                          h.span
                            .class(cn("inline-flex items-center gap-1"))
                            .children(
                              "Expires",
                              InfoTip(h, {
                                key: "expires",
                                props: {
                                  text: "Send again extends it by 7 days",
                                  label: "About expiry",
                                },
                              }),
                            ),
                        ),
                        TableHead(h, { align: "end" }).children(
                          h.span.class(cn("sr-only")).children("Actions"),
                        ),
                      ),
                    ),
                    TableBody(h).children(value.map(row)),
                  ),
          }),
        ),
      ),
      // The question is asked of the invitation in the Model. Once it is
      // answered there is nothing to name, so the dialog goes at once.
      AlertDialog(h, {
        props: { open: model.revoking !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => InvitationsSectionMessage.CancelledRevoke(),
          Settled: () => undefined,
        },
        view: (alertDialog) =>
          h.div.children(
            alertDialog.portal(h.div)?.children(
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
                      "Revoke invitation?",
                    ),
                    AlertDialogDescription(h, alertDialog).children(
                      revoking === undefined
                        ? "The link in its mail stops working immediately."
                        : `The link sent to ${revoking.email} stops working immediately.`,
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
                      onPress: InvitationsSectionMessage.ClickedConfirmRevoke(),
                    }).children("Revoke invitation"),
                  ),
                ),
              ),
            ),
          ),
      }),
    );
  },
});

export const InvitationsSection = InvitationsSectionNoDeps.pipe(
  Component.provide([
    ListInvitations.layer,
    InviteMember.layer,
    SendInvitationAgain.layer,
    RevokeInvitation.layer,
  ]),
);
