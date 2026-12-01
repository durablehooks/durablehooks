/**
 * Where the link in an invitation's mail leads, for someone signed in: who
 * invited them, to which workspace, as what, with Accept and Decline.
 * Accepting goes to the workspace. An invitation that can no longer be
 * answered (expired, revoked, accepted, declined) says so, and what to do.
 *
 * The server shows an invitation only to the account with the address it
 * was sent to, and answers anyone else exactly as it answers an identifier
 * that never existed. So does this screen: "There is no invitation here
 * for this account", the address they are signed in as, and a way to sign
 * out. Signing out leaves the address as it is, so the way in shows at the
 * same link, for the address it names (`SignInPage.ts`).
 *
 * Someone signed out never reaches this: the dashboard's root shows the
 * way in first, and comes back here once they are in. On a deployment that
 * sends no mail there are no invitations, and this is the page that is not
 * there, as it always was.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  InvitationId,
  type ReceivedInvitation,
} from "@durablehooks/tenancy/domain/Invitation";
import {
  Command,
  Component,
  Head,
  Router,
  UiSchema,
  type View,
} from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Button, buttonVariants } from "#ui/button";
import {
  Centered,
  CenteredActions,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { Hint } from "#ui/label";
import { failureOf } from "../../components/Parts.ts";
import { asRole, ended, inviterOf } from "../../domain/Invitations.ts";
import { GetInvitation } from "../../queries/GetInvitation.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { InvitationsTag, PlacesTag, SessionTag } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { SignIn } from "../../services/SignIn.ts";

const InvitationRoute = AppRoute.subset(["Invitation"]);

export const InvitationPageMessage = UiSchema.TaggedEnum({
  ClickedAccept: {},
  /**
   * The workspace was joined. `environmentId` is the first of its
   * environments, where the dashboard opens it; `null` when it has none.
   */
  SucceededAcceptInvitation: {
    workspace: Schema.String,
    environmentId: Schema.NullOr(EnvironmentId),
  },
  FailedAcceptInvitation: { message: Schema.String },
  ClickedDecline: {},
  FailedDeclineInvitation: { message: Schema.String },
  ClickedSignOut: {},
  FailedSignOut: {},
  // A decline sends nothing: the invitation is read again, and says it was
  // declined. A sign-out sends nothing either: the session is read again,
  // and the way in shows at this same address.
});

/**
 * Why an answer was not taken: the server's own words for an invitation
 * that is no longer pending, and the dashboard's for anything else.
 */
const answerRefusal = (error: unknown): string =>
  Predicate.isTagged(error, "InvitationNotPending") &&
  Predicate.hasProperty(error, "message") &&
  typeof error.message === "string"
    ? error.message
    : Failure.from(error).message;

/**
 * Accepts the invitation, then finds where to open the workspace: its
 * first environment. The workspace is joined once the first call answers;
 * if the second cannot, the dashboard opens wherever it would.
 */
export class AcceptInvitation extends Command.Service<AcceptInvitation>()(
  "invitations/AcceptInvitation",
  {
    args: { invitationId: InvitationId },
    success: InvitationPageMessage,
    invalidates: () => [InvitationsTag, PlacesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ invitationId }) =>
        api.invitations.accept({ params: { invitationId } }).pipe(
          Effect.flatMap((accepted) =>
            api.environments
              .list({ params: { workspaceId: accepted.workspace.id } })
              .pipe(
                Effect.map((environments) => environments[0]?.id ?? null),
                Effect.orElseSucceed(() => null),
                Effect.map((environmentId) =>
                  InvitationPageMessage.SucceededAcceptInvitation({
                    workspace: accepted.workspace.name,
                    environmentId,
                  }),
                ),
              ),
          ),
          Effect.catch((error) =>
            Effect.succeed(
              InvitationPageMessage.FailedAcceptInvitation({
                message: answerRefusal(error),
              }),
            ),
          ),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class DeclineInvitation extends Command.Service<DeclineInvitation>()(
  "invitations/DeclineInvitation",
  {
    args: { invitationId: InvitationId },
    success: Schema.Union([InvitationPageMessage, Component.Noop]),
    invalidates: () => [InvitationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ invitationId }) =>
        api.invitations.decline({ params: { invitationId } }).pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              InvitationPageMessage.FailedDeclineInvitation({
                message: answerRefusal(error),
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Signs out, so the same link can be opened with another account. */
export class SignOutOfInvitation extends Command.Service<SignOutOfInvitation>()(
  "invitations/SignOut",
  {
    success: Schema.Union([InvitationPageMessage, Component.Noop]),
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
            onFailure: () => InvitationPageMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

export const InvitationPageNoDeps = Html.component({
  name: "InvitationPage",
  props: Schema.Struct({
    route: InvitationRoute,
    /** The address of the account looking. */
    email: Schema.String,
  }),
  model: Schema.Struct({
    /** Why the last answer was not taken, if it was not. */
    error: Schema.NullOr(Schema.String),
    /** The workspace joined, while the dashboard goes there. */
    joined: Schema.NullOr(Schema.String),
  }),
  message: InvitationPageMessage,
  restore: false,
  queries: {
    methods: { query: GetSignInMethods, args: () => ({}) },
    invitation: {
      query: GetInvitation,
      args: ({ props, queries }) =>
        AsyncResult.isSuccess(queries.methods) && queries.methods.value.mail
          ? { invitationId: props.route.params.invitationId }
          : undefined,
    },
  },
}).make({
  init: () => ({ error: null, joined: null }),
  update: {
    ClickedAccept: ($) =>
      $.evolve({ error: null }).run(
        AcceptInvitation.make({
          invitationId: $.props.route.params.invitationId,
        }),
      ),
    SucceededAcceptInvitation: ($, { workspace, environmentId }) =>
      $.evolve({ joined: workspace }).run(
        Router.replace(
          AppRoute,
          environmentId === null
            ? AppRoute.Home()
            : AppRoute.Overview({ params: { environmentId } }),
        ).pipe(Command.asNoop),
      ),
    FailedAcceptInvitation: ($, { message }) => $.evolve({ error: message }),
    ClickedDecline: ($) =>
      $.evolve({ error: null }).run(
        DeclineInvitation.make({
          invitationId: $.props.route.params.invitationId,
        }),
      ),
    FailedDeclineInvitation: ($, { message }) => $.evolve({ error: message }),
    ClickedSignOut: ($) =>
      $.evolve({ error: null }).run(SignOutOfInvitation.make()),
    FailedSignOut: ($) =>
      $.evolve({
        error: "You could not be signed out. Try again in a moment.",
      }),
  },
  head: () => [Head.title("Invitation")],
  view: (h, model) => {
    const { email } = h.props;
    const accepting = h.isRunning(AcceptInvitation);
    const declining = h.isRunning(DeclineInvitation);
    const signingOut = h.isRunning(SignOutOfInvitation);

    type Msg = typeof InvitationPageMessage.Type;
    const box = (
      title: string,
      text: View.Input<Msg>,
      ...rest: ReadonlyArray<View.Input<Msg>>
    ) =>
      Centered(h).children(
        CenteredMark(h),
        CenteredTitle(h).children(title),
        CenteredText(h).children(text),
        ...rest,
      );

    const problem =
      model.error !== null &&
      Hint(h, { tone: "destructive", class: cn("mb-4") })
        .attr("role", "alert")
        .children(model.error);

    /** A link that looks like the column's one button. */
    const dashboard = h.a
      .class(
        buttonVariants({ variant: "outline", size: "lg", class: cn("w-full") }),
      )
      .attr("href", href(AppRoute.Home()))
      .children("Open the dashboard");

    const signedInAs = (text: string) =>
      box(
        text === "forbidden"
          ? "Confirm your address first"
          : "There is no invitation here for this account",
        [
          "You are signed in as ",
          h.strong
            .class(cn("font-medium break-all text-foreground"))
            .children(email),
          text === "forbidden"
            ? ". Its address must be confirmed before it can answer an invitation: sign out, and sign in again to be sent a code."
            : ". If the invitation was sent to another address, sign out, and open the link again to sign in with that one.",
        ],
        problem,
        Button(h, {
          size: "lg",
          class: cn("w-full"),
          loading: signingOut,
          onPress: InvitationPageMessage.ClickedSignOut(),
        }).children(signingOut ? "Signing out…" : "Sign out"),
      );

    const pending = (invitation: ReceivedInvitation) =>
      box(
        `Join ${invitation.workspace.name}?`,
        [
          h.strong
            .class(cn("font-medium text-foreground"))
            .children(inviterOf(invitation.invitedBy)),
          ` invited you to join the workspace ${invitation.workspace.name} on Durablehooks, as ${asRole[invitation.role]}.`,
        ],
        problem,
        CenteredActions(h).children(
          Button(h, {
            size: "lg",
            loading: accepting,
            props: { disabled: declining },
            onPress: InvitationPageMessage.ClickedAccept(),
          }).children(accepting ? "Joining…" : "Accept"),
          Button(h, {
            variant: "outline",
            size: "lg",
            loading: declining,
            props: { disabled: accepting },
            onPress: InvitationPageMessage.ClickedDecline(),
          }).children(declining ? "Declining…" : "Decline"),
        ),
        CenteredNote(h).children(
          `Sent to ${invitation.email}. It works until ${Format.day(invitation.expiresAt)}.`,
        ),
      );

    if (model.joined !== null) {
      return box(
        `You have joined ${model.joined}`,
        h.span.attr("aria-busy", "true").children("Opening it…"),
      );
    }

    const methods = h.queries.methods;
    if (AsyncResult.isSuccess(methods) && !methods.value.mail) {
      return box(
        "Page not found",
        "There is nothing at this address.",
        dashboard,
      );
    }
    if (AsyncResult.isFailure(methods)) {
      return box(
        "Durablehooks could not be reached",
        "Check your connection, then reload this page.",
      );
    }

    return AsyncResult.match(h.queries.invitation, {
      onInitial: () =>
        Centered(h).children(
          CenteredMark(h),
          h.p
            .attr("aria-busy", "true")
            .class(cn("text-muted-foreground"))
            .children("Opening the invitation…"),
        ),
      onFailure: (failed) => {
        const failure = failureOf(failed);
        if (failure?.reason === "not-found") return signedInAs("not-found");
        if (failure?.reason === "forbidden") return signedInAs("forbidden");
        return box(
          "Durablehooks could not be reached",
          "Check your connection, then reload this page.",
        );
      },
      onSuccess: ({ value: invitation }) => {
        if (invitation.state === "pending") return pending(invitation);
        const { title, text } = ended(
          invitation.state,
          invitation.workspace.name,
          inviterOf(invitation.invitedBy),
        );
        return box(title, text, problem, dashboard);
      },
    });
  },
});

export const InvitationPage = InvitationPageNoDeps.pipe(
  Component.provide([
    GetSignInMethods.layer,
    GetInvitation.layer,
    AcceptInvitation.layer,
    DeclineInvitation.layer,
    SignOutOfInvitation.layer,
  ]),
);
