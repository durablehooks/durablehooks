/**
 * One person: their account, the workspaces they are in with each one's
 * environments, their sessions, and what operators did to the account
 * before, with what an operator can do to it now. Ending their
 * sessions signs them out everywhere and they can sign in again;
 * disabling the account signs them out and keeps them out until it is
 * enabled. Neither touches their workspaces' webhooks or API keys, which
 * belong to environments, not people, and each question says so.
 *
 * Of a session an operator is shown when it began and ends and what
 * program holds it: never its token.
 */
import type { EnvironmentEntry } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import type {
  PersonDetail,
  PersonSession,
  PersonWorkspace,
} from "@durablehooks/tenancy/domain/Person";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Banner } from "#ui/banner";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { TextLink } from "#ui/link";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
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
import { History, historyLength } from "../../components/History.ts";
import { DisabledBadge, SuspendedBadge } from "../../components/Marks.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  maxReasonLength,
  ReasonDialog,
} from "../../components/ReasonDialog.ts";
import { lastActive, lastActiveMeans } from "../../domain/People.ts";
import { GetPerson } from "../../queries/GetPerson.ts";
import { ListLog } from "../../queries/ListLog.ts";
import { LogTag, PeopleTag } from "../../queries/tags.ts";
import {
  AdminRoute,
  environmentHref,
  historyHref,
  href,
  workspaceHref,
} from "../../routes.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

const PersonRoute = AdminRoute.subset(["Person"]);

/** The questions this screen asks about the account. */
const Asking = Schema.Literals(["end-sessions", "disable", "enable"]);

export const PersonPageMessage = UiSchema.TaggedEnum({
  ClickedEndSessions: {},
  ClickedDisable: {},
  ClickedEnable: {},
  CancelledAction: {},
  SubmittedEndSessionsForm: { reason: Schema.optional(Schema.String) },
  SubmittedDisableForm: { reason: Schema.optional(Schema.String) },
  SubmittedEnableForm: { reason: Schema.optional(Schema.String) },
  SucceededEndSessions: { ended: Schema.Int },
  SucceededChangeAccount: {},
  FailedChangeAccount: { message: Schema.String },
  ClickedDismissNotice: {},
});
type PersonPageMessage = typeof PersonPageMessage.Type;

const failed = (error: unknown): PersonPageMessage =>
  PersonPageMessage.FailedChangeAccount({
    message: Failure.from(error).message,
  });

/** Signs the person out everywhere. */
export class EndSessions extends Command.Service<EndSessions>()(
  "people/EndSessions",
  {
    args: { userId: UserId, reason: Schema.optional(Reason) },
    success: PersonPageMessage,
    invalidates: () => [PeopleTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ userId, reason }) =>
        api.people
          .endSessions({ params: { userId }, payload: { reason } })
          .pipe(
            Effect.match({
              onSuccess: ({ ended }) =>
                PersonPageMessage.SucceededEndSessions({ ended }),
              onFailure: failed,
            }),
          );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Disables the account, which signs it out and keeps it out. */
export class DisablePerson extends Command.Service<DisablePerson>()(
  "people/DisablePerson",
  {
    args: { userId: UserId, reason: Reason },
    success: PersonPageMessage,
    invalidates: () => [PeopleTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ userId, reason }) =>
        api.people.disable({ params: { userId }, payload: { reason } }).pipe(
          Effect.match({
            onSuccess: () => PersonPageMessage.SucceededChangeAccount(),
            onFailure: failed,
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Lets a disabled account sign in again. */
export class EnablePerson extends Command.Service<EnablePerson>()(
  "people/EnablePerson",
  {
    args: { userId: UserId, reason: Reason },
    success: PersonPageMessage,
    invalidates: () => [PeopleTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ userId, reason }) =>
        api.people.enable({ params: { userId }, payload: { reason } }).pipe(
          Effect.match({
            onSuccess: () => PersonPageMessage.SucceededChangeAccount(),
            onFailure: failed,
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

const isReason = Schema.is(Reason);

const tooLong = `A reason is at most ${maxReasonLength} characters.`;
const missing = "Give a reason. It is kept in the log with the change.";

export const PersonPageNoDeps = Html.component({
  name: "PersonPage",
  props: Schema.Struct({ route: PersonRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /** The question open about the account, until it is answered. */
    asking: Schema.NullOr(Asking),
    /** What went wrong with the last answer to it. */
    error: Schema.NullOr(Schema.String),
    /** What the screen last did, said once above the account. */
    notice: Schema.NullOr(Schema.String),
  }),
  message: PersonPageMessage,
  queries: {
    person: {
      query: GetPerson,
      args: ({ props }) => ({ userId: props.route.params.userId }),
    },
    history: {
      query: ListLog,
      args: ({ props }) => ({
        target: { kind: "user", id: props.route.params.userId },
        limit: historyLength,
      }),
    },
  },
}).make({
  init: () => ({ asking: null, error: null, notice: null }),
  update: {
    ClickedEndSessions: ($) =>
      $.evolve({ asking: "end-sessions", error: null, notice: null }),
    ClickedDisable: ($) =>
      $.evolve({ asking: "disable", error: null, notice: null }),
    ClickedEnable: ($) =>
      $.evolve({ asking: "enable", error: null, notice: null }),
    CancelledAction: ($) => $.evolve({ asking: null, error: null }),
    SubmittedEndSessionsForm: ($, { reason }) =>
      $.model.asking !== "end-sessions"
        ? $.model
        : reason !== undefined && !isReason(reason)
          ? $.evolve({ error: tooLong })
          : $.evolve({ error: null }).run(
              EndSessions.make({
                userId: $.props.route.params.userId,
                reason,
              }),
            ),
    SubmittedDisableForm: ($, { reason }) =>
      $.model.asking !== "disable"
        ? $.model
        : reason === undefined
          ? $.evolve({ error: missing })
          : !isReason(reason)
            ? $.evolve({ error: tooLong })
            : $.evolve({ error: null }).run(
                DisablePerson.make({
                  userId: $.props.route.params.userId,
                  reason,
                }),
              ),
    SubmittedEnableForm: ($, { reason }) =>
      $.model.asking !== "enable"
        ? $.model
        : reason === undefined
          ? $.evolve({ error: missing })
          : !isReason(reason)
            ? $.evolve({ error: tooLong })
            : $.evolve({ error: null }).run(
                EnablePerson.make({
                  userId: $.props.route.params.userId,
                  reason,
                }),
              ),
    SucceededEndSessions: ($, { ended }) =>
      $.evolve({
        asking: null,
        error: null,
        notice:
          ended === 0
            ? "They had no session to end."
            : `Ended ${ended === 1 ? "their one session" : `${Format.count(ended)} sessions`}. They are signed out everywhere, and can sign in again.`,
      }),
    SucceededChangeAccount: ($) => $.evolve({ asking: null, error: null }),
    // The question stays open, with the server's words under the field: an
    // operator's own account, for one, cannot be disabled.
    FailedChangeAccount: ($, { message }) => $.evolve({ error: message }),
    ClickedDismissNotice: ($) => $.evolve({ notice: null }),
  },
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.person)
        ? queries.person.value.person.email
        : "Person",
    ),
  ],
  view: (h, model) => {
    const { now } = h.props;
    const list = href(AdminRoute.People({ search: {} }));

    const crumbs = (current: string) =>
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: list }).children("People"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(current),
      );

    const environmentItem = (environment: EnvironmentEntry) =>
      h.li
        .key(environment.id)
        .class(cn("flex min-w-0 items-center gap-1.5"))
        .attr(
          "data-suspended",
          environment.suspendedAt === null ? undefined : "",
        )
        .children(
          TextLink(h, {
            href: environmentHref(environment.id),
            class: cn("truncate"),
          }).children(environment.name),
          Code(h, { class: cn("text-muted-foreground") }).children(
            environment.slug,
          ),
          environment.suspendedAt !== null && SuspendedBadge(h),
        );

    // A row holds several links (the workspace and its environments), so
    // it is not one link: each is its own.
    const workspaceRow = (workspace: PersonWorkspace) =>
      TableRow(h)
        .key(workspace.workspaceId)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            TextLink(h, {
              href: workspaceHref(workspace.workspaceId),
              class: cn("font-medium"),
            }).children(workspace.name),
            workspace.environments.length === 0
              ? h.p
                  .class(cn("mt-1 text-xs text-muted-foreground"))
                  .children("No environments")
              : h.ul
                  .class(cn("mt-1 flex flex-col gap-1 text-xs"))
                  .attr("aria-label", `Environments of ${workspace.name}`)
                  .children(workspace.environments.map(environmentItem)),
          ),
          TableCell(h, {
            align: "end",
            class: cn("text-muted-foreground capitalize"),
          }).children(workspace.role),
        );

    const sessionRow = (session: PersonSession, index: number) =>
      TableRow(h)
        .key(String(index))
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div
                .attr("title", Format.moment(session.createdAt))
                .children(Format.ago(now, session.createdAt)),
              h.div
                .class(cn("truncate text-xs text-muted-foreground md:hidden"))
                .attr("title", session.userAgent ?? undefined)
                .children(session.userAgent ?? "Program not given"),
            ),
          ),
          TableCell(h, { class: cn("text-muted-foreground") })
            .attr("title", Format.moment(session.expiresAt))
            .children(Format.day(session.expiresAt)),
          TableCell(h, {
            hideBelow: "md",
            class: cn("max-w-120 text-muted-foreground"),
          })
            .attr("title", session.userAgent ?? undefined)
            .children(
              session.userAgent === null
                ? h.span
                    .class(cn("text-faint-foreground"))
                    .children("Not given")
                : Code(h).children(session.userAgent),
            ),
        );

    const loaded = (detail: PersonDetail) => {
      const { person } = detail;
      const disabled = person.disabledAt !== null;
      return [
        crumbs(person.email),
        PageHeader(h, {
          title: person.email,
          beside: disabled && DisabledBadge(h),
          description: person.name,
          actions: h.div
            .class(cn("flex flex-wrap items-center gap-2"))
            .children(
              Button(h, {
                variant: "outline",
                onPress: PersonPageMessage.ClickedEndSessions(),
              }).children("End sessions"),
              disabled
                ? Button(h, {
                    onPress: PersonPageMessage.ClickedEnable(),
                  }).children("Enable")
                : Button(h, {
                    variant: "destructive-outline",
                    onPress: PersonPageMessage.ClickedDisable(),
                  }).children("Disable"),
            ),
        }),
        model.notice !== null &&
          Banner(h, {
            variant: "success",
            class: cn("flex-nowrap justify-between"),
          })
            .attr("role", "status")
            .children(
              h.span.class(cn("min-w-0")).children(model.notice),
              Button(h, {
                variant: "ghost",
                size: "sm",
                onPress: PersonPageMessage.ClickedDismissNotice(),
              }).children("Dismiss"),
            ),
        person.disabledAt !== null &&
          Banner(h, { variant: "destructive", class: cn("items-start") })
            .attr("role", "status")
            .attr("data-slot", "disabled-banner")
            .children(
              Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
              h.div
                .class(cn("min-w-0 flex-1"))
                .children(
                  h.strong
                    .class(cn("font-semibold"))
                    .children(
                      `Disabled ${Format.ago(now, person.disabledAt)}, since ${Format.moment(person.disabledAt)}`,
                    ),
                  h.p
                    .class(cn("mt-0.5 text-muted-foreground"))
                    .children(
                      "They cannot sign in. Their workspaces keep receiving webhooks, and API keys keep working.",
                    ),
                ),
            ),
        Details(h).children(
          Detail(h, { label: "Name", value: person.name }),
          Detail(h, {
            label: "Address",
            value: person.email,
            title: person.email,
          }),
          Detail(h, {
            label: "State",
            value: disabled
              ? Status(h, {
                  class: cn("font-medium text-destructive"),
                }).children(
                  Dot(h, { tone: "destructive" }),
                  "Disabled: cannot sign in",
                )
              : Status(h).children(
                  Dot(h, { tone: "success" }),
                  "Active: can sign in",
                ),
          }),
          Detail(h, {
            label: "Last active",
            value: lastActive(now, person.lastActiveAt),
            title: lastActiveMeans,
          }),
          Detail(h, {
            label: "Joined",
            value: `${Format.day(person.createdAt)} (${Format.ago(now, person.createdAt)})`,
            title: Format.moment(person.createdAt),
          }),
          Detail(h, {
            label: "Identifier",
            value: Code(h).children(person.id),
            title: person.id,
          }),
        ),
        Section(h).children(
          SectionHeader(h, {
            title: "Workspaces",
            description:
              "The workspaces they are a member of, their role, and each workspace's environments.",
          }),
          TableFrame(h).children(
            detail.workspaces.length === 0
              ? State(h, {
                  title: "In no workspace",
                  text: "They are given one when they first log in.",
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Workspace"),
                      TableHead(h, { align: "end" }).children("Role"),
                    ),
                  ),
                  TableBody(h).children(detail.workspaces.map(workspaceRow)),
                ),
          ),
        ),
        Section(h).children(
          SectionHeader(h, {
            title: "Sessions",
            description:
              "Each browser and terminal signed in, newest first. Ending them signs them out of all.",
          }),
          TableFrame(h).children(
            detail.sessions.length === 0
              ? State(h, {
                  title: "Not signed in anywhere",
                  text: "They have no session.",
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Started"),
                      TableHead(h).children("Expires"),
                      TableHead(h, { hideBelow: "md" }).children("Program"),
                    ),
                  ),
                  TableBody(h).children(detail.sessions.map(sessionRow)),
                ),
          ),
        ),
        History(h, {
          result: h.queries.history,
          now,
          log: historyHref({ kind: "user", id: person.id }),
          noun: "person",
        }),
        ReasonDialog(h, {
          key: "end-sessions",
          open: model.asking === "end-sessions",
          title: `Sign ${person.email} out everywhere?`,
          description:
            "Every session they have ends now, in browsers and terminals alike.",
          points: [
            "They can sign in again at once; nothing stops them.",
            "Their workspaces, webhooks and API keys are not touched.",
          ],
          confirm: "End sessions",
          reason: "optional",
          busy: h.isRunning(EndSessions),
          error: model.asking === "end-sessions" ? model.error : null,
          onSubmit: (reason) =>
            PersonPageMessage.SubmittedEndSessionsForm({ reason }),
          onCancel: PersonPageMessage.CancelledAction(),
        }),
        ReasonDialog(h, {
          key: "disable",
          open: model.asking === "disable",
          title: `Disable ${person.email}?`,
          description: "They are signed out, and cannot sign in until enabled.",
          points: [
            "Every session they have ends now, and no new one can begin.",
            "Their workspaces keep receiving webhooks and sending deliveries.",
            "API keys keep working: they belong to environments, not people. Revoke one from its environment.",
          ],
          confirm: "Disable account",
          reason: "required",
          destructive: true,
          busy: h.isRunning(DisablePerson),
          error: model.asking === "disable" ? model.error : null,
          onSubmit: (reason) =>
            PersonPageMessage.SubmittedDisableForm({ reason }),
          onCancel: PersonPageMessage.CancelledAction(),
        }),
        ReasonDialog(h, {
          key: "enable",
          open: model.asking === "enable",
          title: `Enable ${person.email}?`,
          description: "They can sign in again, as before.",
          confirm: "Enable account",
          reason: "required",
          busy: h.isRunning(EnablePerson),
          error: model.asking === "enable" ? model.error : null,
          onSubmit: (reason) =>
            PersonPageMessage.SubmittedEnableForm({ reason }),
          onCancel: PersonPageMessage.CancelledAction(),
        }),
      ];
    };

    return Page(h, { width: "full" }).children(
      AsyncResult.match(h.queries.person, {
        onInitial: () => [crumbs("Person"), Loading(h)],
        onFailure: (result) => {
          const failure = failureOf(result);
          return [
            crumbs("Person"),
            TableFrame(h).children(
              failure?.reason === "not-found"
                ? State(h, {
                    alert: true,
                    title: "No such person",
                    text: "There is no account with this identifier.",
                    action: h.a
                      .class(buttonVariants({ variant: "outline", size: "sm" }))
                      .attr("href", list)
                      .children("Open People"),
                  })
                : Problem(h, failure),
            ),
          ];
        },
        onSuccess: ({ value }) => loaded(value),
      }),
    );
  },
});

export const PersonPage = PersonPageNoDeps.pipe(
  Component.provide([
    GetPerson.layer,
    ListLog.layer,
    EndSessions.layer,
    DisablePerson.layer,
    EnablePerson.layer,
  ]),
);
