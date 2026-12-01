/**
 * One environment, as an operator sees it: the screen they decide on, and
 * act from. It reads, top to bottom, in the order a decision is made:
 * whose it is and whether it is suspended (and by whom, and why), with
 * the actions beside that; then what it has been doing over a window the
 * operator picks, step by step and by host; then how each source's
 * webhooks are verified, and what was held; then what it has used over the
 * last 30 days; then its deliveries, a page at a time and narrowed to a
 * state; then its API keys; then what operators did to it before.
 *
 * Activity is the object's, live. Usage is the ledger's: the totals the
 * environment reports every few minutes, kept for good, so the two may
 * differ by those minutes, and the section says so. The two are read
 * apart, and neither waits for the other. The ledger outlives the
 * environment, so a deleted one, which the directory no longer has, still
 * shows what it used here.
 *
 * Verification is a read of its own too (`GetEnvironmentSources`), so the
 * screen draws without it: of each source, how it verifies and in which
 * mode, whether a secret is set (never which), and the last day's
 * verdicts. A source that verifies with no secret is marked, since every
 * webhook from it fails. Of a delivery, the verdict on its request is not
 * shown: the object's page of deliveries does not carry it, and a held
 * webhook has no delivery to show it on.
 *
 * Whether it is suspended is the object's answer (`suspended`,
 * `suspendedAt`), which is what is enforced, never the directory's copy;
 * who suspended it and why is the suspend in the operator log that made
 * the pause it is under now, picked by its time (`domain/Suspension.ts`). Of its deliveries an operator is shown no body, no header and of a
 * destination only its host: the API gives no more, and nothing here
 * links to more. A destination is never named: what routing calls it is
 * the tenant's.
 *
 * What narrows its deliveries (a state, the page) is in the address, with
 * the window, so a link shows the same screen.
 *
 * Every action is asked first, in a `ReasonDialog` that says in plain
 * words what will happen and what will not, and takes the reason the log
 * keeps. Deleting asks for the environment's slug to be typed as well, and
 * cannot be confirmed until it is. The Model holds which question is open,
 * what went wrong with the last answer, and the slug typed; never what the
 * environment is, which stays in the query's result.
 */
import type {
  OperatorActivity,
  OperatorDelivery,
  OperatorEnvironment,
  OperatorEnvironmentUsage,
  OperatorSource,
  OperatorSources,
} from "@durablehooks/api/AdminApi";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { type ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import {
  ActionName,
  Reason,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { Button, buttonVariants } from "#ui/button";
import { Card, CardHeader, CardTitle } from "#ui/card";
import {
  Chart,
  ChartBar,
  ChartBars,
  ChartLegend,
  ChartLegendItem,
  ChartSegment,
  ChartXAxis,
  ChartYAxis,
  chartCeiling,
} from "#ui/chart";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { TextLink } from "#ui/link";
import { Filter } from "#ui/filter";
import { FilterBar } from "#ui/filter-bar";
import { Pager } from "#ui/listing";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
import { Loading, State } from "#ui/state";
import { Dot, Live, Status } from "#ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { DeliveryState, LastResponse, via } from "../../components/Delivery.ts";
import { SuspendedBadge } from "../../components/Marks.ts";
import { History, historyLength } from "../../components/History.ts";
import { suspendedBy, suspendsRead } from "../../domain/Suspension.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  StorageUsed,
  UsageChart,
  UsageFigures,
} from "../../components/Usage.ts";
import * as Usage from "../../domain/Usage.ts";
import * as Verification from "../../domain/Verification.ts";
import {
  maxReasonLength,
  ReasonDialog,
} from "../../components/ReasonDialog.ts";
import { GetEnvironment } from "../../queries/GetEnvironment.ts";
import { GetEnvironmentSources } from "../../queries/GetEnvironmentSources.ts";
import { GetEnvironmentUsage } from "../../queries/GetEnvironmentUsage.ts";
import { ListEnvironmentDeliveries } from "../../queries/ListEnvironmentDeliveries.ts";
import { ListLog } from "../../queries/ListLog.ts";
import { DirectoryTag, LogTag, UsageTag } from "../../queries/tags.ts";
import { AdminRoute, historyHref, href, workspaceHref } from "../../routes.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

const EnvironmentRoute = AdminRoute.subset(["Environment"]);

/** The questions this screen asks about the environment as a whole. */
const Asking = Schema.Literals(["suspend", "resume", "delete"]);

export const EnvironmentPageMessage = UiSchema.TaggedEnum({
  ClickedSuspend: {},
  ClickedResume: {},
  ClickedDelete: {},
  ClickedRevokeKey: { keyId: ApiKeyId },
  ClickedRetry: {},
  ClickedRetryUsage: {},
  CancelledAction: {},
  UpdatedDeleteSlug: { value: Schema.String },
  SubmittedSuspendForm: { reason: Schema.optional(Schema.String) },
  SubmittedResumeForm: { reason: Schema.optional(Schema.String) },
  SubmittedDeleteForm: { reason: Schema.optional(Schema.String) },
  SubmittedRevokeForm: { reason: Schema.optional(Schema.String) },
  SucceededChangeEnvironment: {},
  FailedChangeEnvironment: { message: Schema.String },
  SucceededDeleteEnvironment: { workspaceId: Schema.NullOr(WorkspaceId) },
  FailedDeleteEnvironment: { message: Schema.String },
  SucceededRevokeKey: {},
  FailedRevokeKey: { message: Schema.String },
  PickedDeliveriesState: { value: Schema.String },
});

const isDeliveryStatus = Schema.is(DeliveryStatus);
type EnvironmentPageMessage = typeof EnvironmentPageMessage.Type;

/** What a change answers with, as this screen's message. */
const answered = <A, E>(
  effect: Effect.Effect<A, E>,
  succeeded: () => EnvironmentPageMessage,
  failed: (message: string) => EnvironmentPageMessage,
) =>
  effect.pipe(
    Effect.match({
      onSuccess: succeeded,
      onFailure: (error) => failed(Failure.from(error).message),
    }),
  );

/** Suspends the environment: its object refuses webhooks and sends nothing. */
export class SuspendEnvironment extends Command.Service<SuspendEnvironment>()(
  "directory/SuspendEnvironment",
  {
    args: { environmentId: EnvironmentId, reason: Reason },
    success: EnvironmentPageMessage,
    invalidates: () => [DirectoryTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, reason }) =>
        answered(
          api.directory.suspendEnvironment({
            params: { environmentId },
            payload: { reason },
          }),
          () => EnvironmentPageMessage.SucceededChangeEnvironment(),
          (message) =>
            EnvironmentPageMessage.FailedChangeEnvironment({ message }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Resumes the environment: it accepts webhooks and sends what is pending. */
export class ResumeEnvironment extends Command.Service<ResumeEnvironment>()(
  "directory/ResumeEnvironment",
  {
    args: { environmentId: EnvironmentId, reason: Reason },
    success: EnvironmentPageMessage,
    invalidates: () => [DirectoryTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, reason }) =>
        answered(
          api.directory.resumeEnvironment({
            params: { environmentId },
            payload: { reason },
          }),
          () => EnvironmentPageMessage.SucceededChangeEnvironment(),
          (message) =>
            EnvironmentPageMessage.FailedChangeEnvironment({ message }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/**
 * Deletes the environment and everything it holds. `workspaceId` is only
 * carried through, so the screen knows where to go once it is gone.
 */
export class DeleteEnvironment extends Command.Service<DeleteEnvironment>()(
  "directory/DeleteEnvironment",
  {
    args: {
      environmentId: EnvironmentId,
      slug: EnvironmentSlug,
      reason: Reason,
      workspaceId: Schema.NullOr(WorkspaceId),
    },
    success: EnvironmentPageMessage,
    invalidates: () => [DirectoryTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, slug, reason, workspaceId }) =>
        answered(
          api.directory.deleteEnvironment({
            params: { environmentId },
            payload: { slug, reason },
          }),
          () =>
            EnvironmentPageMessage.SucceededDeleteEnvironment({ workspaceId }),
          (message) =>
            EnvironmentPageMessage.FailedDeleteEnvironment({ message }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Revokes one of the environment's API keys, at once and for good. */
export class RevokeKey extends Command.Service<RevokeKey>()(
  "directory/RevokeKey",
  {
    args: { keyId: ApiKeyId, reason: Reason },
    success: EnvironmentPageMessage,
    invalidates: () => [DirectoryTag, LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ keyId, reason }) =>
        answered(
          api.directory.revokeKey({ params: { keyId }, payload: { reason } }),
          () => EnvironmentPageMessage.SucceededRevokeKey(),
          (message) => EnvironmentPageMessage.FailedRevokeKey({ message }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Reads the environment again, after nothing answered. */
export class ReadEnvironmentAgain extends Command.Service<ReadEnvironmentAgain>()(
  "directory/ReadEnvironmentAgain",
  { invalidates: () => [DirectoryTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** Reads the environment's usage again, after nothing answered. */
export class ReadEnvironmentUsageAgain extends Command.Service<ReadEnvironmentUsageAgain>()(
  "usage/ReadEnvironmentUsageAgain",
  { invalidates: () => [UsageTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/**
 * The window of an environment's usage: a month by the day, long enough
 * to show a trend the live Activity's week cannot, and not in the address.
 */
export const usageWindow: UsageWindow = "30d";

const isReason = Schema.is(Reason);
const isSlug = Schema.is(EnvironmentSlug);

/** Why a reason given cannot be used, or `null` when it can. */
const reasonProblem = (reason: string | undefined): string | null =>
  reason === undefined
    ? "Give a reason. It is kept in the log with the change."
    : reason.length > maxReasonLength
      ? `A reason is at most ${maxReasonLength} characters.`
      : null;

const windows: ReadonlyArray<{
  readonly window: Window;
  readonly label: string;
  readonly over: string;
  readonly before: string;
  readonly chart: string;
}> = [
  {
    window: "1h",
    label: "1h",
    over: "the last hour",
    before: "the hour before",
    chart: "5 minutes",
  },
  {
    window: "24h",
    label: "24h",
    over: "the last day",
    before: "the day before",
    chart: "hour",
  },
  {
    window: "7d",
    label: "7d",
    over: "the last week",
    before: "the week before",
    chart: "6 hours",
  },
];

/** When a bar starts, as the axis and a bar's label say it. */
const stepLabel = (window: Window, at: DateTime.Utc): string =>
  window === "7d"
    ? `${Format.day(at).split(" ").slice(0, 2).join(" ")}, ${Format.hour(at)}`
    : Format.hour(at);

/** The states the deliveries can be narrowed to, in the order offered. */
const states: ReadonlyArray<{
  readonly label: string;
  readonly status: DeliveryStatus | undefined;
}> = [
  { label: "All", status: undefined },
  { label: "Failed", status: "failed" },
  { label: "Pending", status: "pending" },
  { label: "Delivered", status: "delivered" },
];

const suspendAction = ActionName.make("environment.suspend");

export const EnvironmentPageNoDeps = Html.component({
  name: "EnvironmentPage",
  props: Schema.Struct({ route: EnvironmentRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /** The question open about the environment, until it is answered. */
    asking: Schema.NullOr(Asking),
    /** The key the operator has asked to revoke, until they answer. */
    revoking: Schema.NullOr(ApiKeyId),
    /** What went wrong with the last answer to the open question. */
    error: Schema.NullOr(Schema.String),
    /** What has been typed to confirm a delete: the slug, if right. */
    typedSlug: Schema.String,
  }),
  message: EnvironmentPageMessage,
  queries: {
    environment: {
      query: GetEnvironment,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: props.route.search.window,
      }),
    },
    usage: {
      query: GetEnvironmentUsage,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: usageWindow,
      }),
    },
    sources: {
      query: GetEnvironmentSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    deliveries: {
      query: ListEnvironmentDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: props.route.search.status,
        before: props.route.search.before,
      }),
    },
    history: {
      query: ListLog,
      args: ({ props }) => ({
        target: { kind: "environment", id: props.route.params.environmentId },
        limit: historyLength,
      }),
    },
    // Who suspended it and why: asked only while it is.
    suspension: {
      query: ListLog,
      args: ({ props, queries }) =>
        AsyncResult.isSuccess(queries.environment) &&
        queries.environment.value.suspended
          ? {
              target: {
                kind: "environment",
                id: props.route.params.environmentId,
              },
              // Whatever their outcome, and more than the newest: which
              // one made this pause is told by its time (`Suspension.ts`).
              action: suspendAction,
              limit: suspendsRead,
            }
          : undefined,
    },
  },
}).make({
  init: () => ({ asking: null, revoking: null, error: null, typedSlug: "" }),
  update: {
    // Its deliveries in another state, from their newest; Back undoes it.
    PickedDeliveriesState: ($, { value }) =>
      $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          {
            status: isDeliveryStatus(value) ? value : undefined,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    ClickedSuspend: ($) =>
      $.evolve({ asking: "suspend", revoking: null, error: null }),
    ClickedResume: ($) =>
      $.evolve({ asking: "resume", revoking: null, error: null }),
    ClickedDelete: ($) =>
      $.evolve({
        asking: "delete",
        revoking: null,
        error: null,
        typedSlug: "",
      }),
    ClickedRevokeKey: ($, { keyId }) =>
      $.evolve({ asking: null, revoking: keyId, error: null }),
    ClickedRetry: ($) => $.run(ReadEnvironmentAgain.make()),
    ClickedRetryUsage: ($) => $.run(ReadEnvironmentUsageAgain.make()),
    CancelledAction: ($) =>
      $.evolve({ asking: null, revoking: null, error: null, typedSlug: "" }),
    UpdatedDeleteSlug: ($, { value }) => $.evolve({ typedSlug: value }),
    SubmittedSuspendForm: ($, { reason }) => {
      const problem = reasonProblem(reason);
      return $.model.asking !== "suspend"
        ? $.model
        : problem !== null || reason === undefined || !isReason(reason)
          ? $.evolve({ error: problem })
          : $.evolve({ error: null }).run(
              SuspendEnvironment.make({
                environmentId: $.props.route.params.environmentId,
                reason,
              }),
            );
    },
    SubmittedResumeForm: ($, { reason }) => {
      const problem = reasonProblem(reason);
      return $.model.asking !== "resume"
        ? $.model
        : problem !== null || reason === undefined || !isReason(reason)
          ? $.evolve({ error: problem })
          : $.evolve({ error: null }).run(
              ResumeEnvironment.make({
                environmentId: $.props.route.params.environmentId,
                reason,
              }),
            );
    },
    SubmittedDeleteForm: ($, { reason }) => {
      const loaded = $.queries.environment;
      if ($.model.asking !== "delete" || !AsyncResult.isSuccess(loaded)) {
        return $.model;
      }
      const { record } = loaded.value;
      const slug = $.model.typedSlug.trim();
      // The button is disabled until the slug matches; this is the same
      // guard for an answer that reached here another way.
      if (slug !== record.environment.slug || !isSlug(slug)) {
        return $.evolve({
          error: "Type the environment's slug exactly, to show it is this one.",
        });
      }
      const problem = reasonProblem(reason);
      return problem !== null || reason === undefined || !isReason(reason)
        ? $.evolve({ error: problem })
        : $.evolve({ error: null }).run(
            DeleteEnvironment.make({
              environmentId: $.props.route.params.environmentId,
              slug,
              reason,
              workspaceId: record.workspace?.id ?? null,
            }),
          );
    },
    SubmittedRevokeForm: ($, { reason }) => {
      const keyId = $.model.revoking;
      const problem = reasonProblem(reason);
      return keyId === null
        ? $.model
        : problem !== null || reason === undefined || !isReason(reason)
          ? $.evolve({ error: problem })
          : $.evolve({ error: null }).run(RevokeKey.make({ keyId, reason }));
    },
    SucceededChangeEnvironment: ($) => $.evolve({ asking: null, error: null }),
    // The question stays open, with what went wrong under the field.
    FailedChangeEnvironment: ($, { message }) => $.evolve({ error: message }),
    // It is gone: its workspace is where the operator was working.
    SucceededDeleteEnvironment: ($, { workspaceId }) =>
      $.evolve({ asking: null, error: null, typedSlug: "" }).run(
        Router.push(
          AdminRoute,
          workspaceId === null
            ? AdminRoute.Workspaces({ search: {} })
            : AdminRoute.Workspace({ params: { workspaceId } }),
        ).pipe(Command.asNoop),
      ),
    FailedDeleteEnvironment: ($, { message }) => $.evolve({ error: message }),
    SucceededRevokeKey: ($) => $.evolve({ revoking: null, error: null }),
    FailedRevokeKey: ($, { message }) => $.evolve({ error: message }),
  },
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.environment)
        ? queries.environment.value.record.environment.name
        : "Environment",
    ),
  ],
  view: (h, model) => {
    const { route, now } = h.props;
    const { window } = route.search;
    const chosen = windows.find((each) => each.window === window);
    const list = href(AdminRoute.Workspaces({ search: {} }));

    const crumbs = (
      workspace: { readonly id: WorkspaceId; readonly name: string } | null,
      current: string,
    ) =>
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: list }).children("Workspaces"),
        BreadcrumbSeparator(h),
        workspace !== null && [
          BreadcrumbLink(h, {
            href: workspaceHref(workspace.id),
            class: cn("max-w-50 truncate"),
          }).children(workspace.name),
          BreadcrumbSeparator(h),
        ],
        BreadcrumbCurrent(h).children(current),
      );

    /** Whether a machine is listening, in a few words. */
    const presence = ({ presence }: OperatorEnvironment) =>
      !presence.listening
        ? Status(h, { class: cn("text-muted-foreground") }).children(
            Dot(h, { tone: "none" }),
            "No machine is listening",
          )
        : presence.online
          ? Status(h).children(
              Dot(h, { tone: "success" }),
              presence.heardAt === null
                ? "A machine is listening"
                : `A machine is listening, heard from ${Format.ago(now, presence.heardAt)}`,
            )
          : Status(h).children(
              Dot(h, { tone: "warning" }),
              presence.heardAt === null
                ? "A machine is connected, and has not been heard from"
                : `A machine is connected, last heard from ${Format.ago(now, presence.heardAt)}`,
            );

    const facts = (environment: OperatorEnvironment) => {
      const { record } = environment;
      return Details(h).children(
        Detail(h, {
          label: "Workspace",
          value:
            record.workspace === null
              ? h.span
                  .class(cn("text-muted-foreground"))
                  .children("Its workspace is gone")
              : TextLink(h, {
                  href: workspaceHref(record.workspace.id),
                }).children(record.workspace.name),
          title: record.workspace?.name,
        }),
        Detail(h, {
          label: "State",
          value: environment.suspended
            ? Status(h, { class: cn("font-medium text-destructive") }).children(
                Dot(h, { tone: "destructive" }),
                environment.suspendedAt === null
                  ? "Suspended"
                  : `Suspended since ${Format.moment(environment.suspendedAt)}`,
              )
            : Status(h).children(
                Dot(h, { tone: "success" }),
                "Active: accepting webhooks and sending deliveries",
              ),
        }),
        Detail(h, { label: "Listening", value: presence(environment) }),
        Detail(h, {
          label: "Slug",
          value: Code(h).children(record.environment.slug),
        }),
        Detail(h, {
          label: "Identifier",
          value: Code(h).children(record.environment.id),
          title: record.environment.id,
        }),
        Detail(h, {
          label: "Created",
          value: `${Format.day(record.environment.createdAt)} (${Format.ago(now, record.environment.createdAt)})`,
          title: Format.moment(record.environment.createdAt),
        }),
      );
    };

    const tiles = (activity: OperatorActivity) => {
      const settled = activity.delivered + activity.failed;
      const change = Format.change(activity.received, activity.receivedBefore);
      return Stats(h, {
        class: cn("mb-4 grid-cols-5 max-md:grid-cols-2"),
      }).children(
        Stat(h, {
          label: "Received",
          value: Format.count(activity.received),
          note:
            change === null
              ? `None in ${chosen?.before ?? "the time before"}`
              : `${change} on ${chosen?.before ?? "the time before"}`,
        }),
        Stat(h, {
          label: "Delivered",
          value: Format.count(activity.delivered),
          // What is still waiting is not delivered: said before a share
          // of what settled, which would read as all well.
          note:
            activity.pending > 0
              ? `Of ${Format.count(settled + activity.pending)}, ${Format.count(activity.pending)} still pending`
              : settled === 0
                ? "No deliveries settled"
                : `${Format.percent(activity.delivered, settled)} of those settled`,
        }),
        Stat(h, {
          label: "Failed",
          value: Format.count(activity.failed),
          note:
            activity.failed === 0
              ? "Nothing failed"
              : `${Format.percent(activity.failed, settled)} of those settled`,
        }),
        Stat(h, {
          label: "Pending",
          value: Format.count(activity.pending),
          note:
            activity.retried === 0
              ? "Now, whenever received"
              : `${Format.count(activity.retried)} attempts retried`,
        }).attr(
          "title",
          activity.retried === 0
            ? undefined
            : `${Format.count(activity.retried)} attempts retried in ${chosen?.over ?? "the window"}`,
        ),
        Stat(h, {
          label: "Median response",
          class: cn("max-md:col-span-2"),
          value:
            activity.responseMillis === null
              ? "—"
              : Format.duration(activity.responseMillis.median),
          note:
            activity.responseMillis === null
              ? "No attempts made"
              : `p95 ${Format.duration(activity.responseMillis.p95)}`,
        }),
      );
    };

    /** What settled in each step of the window, drawn as the dashboard draws its own. */
    const chart = (activity: OperatorActivity) => {
      const { steps } = activity;
      const top = chartCeiling(
        Math.max(0, ...steps.map((step) => step.delivered + step.failed)),
      );
      const share = (count: number) => `${((count / top) * 100).toFixed(2)}%`;
      const marks = [0, 0.25, 0.5, 0.75].map(
        (at) => steps[Math.floor(at * steps.length)],
      );
      const title = `Deliveries per ${chosen?.chart ?? "step"}`;
      return Card(h, { class: cn("mb-4") })
        .attr("data-slot", "activity-chart")
        .children(
          CardHeader(h).children(
            CardTitle(h).children(title),
            ChartLegend(h).children(
              ChartLegendItem(h, { tone: "default", label: "Delivered" }),
              ChartLegendItem(h, { tone: "destructive", label: "Failed" }),
            ),
          ),
          Chart(h, { class: cn("p-4") }).children(
            ChartYAxis(h).children(
              h.span.children(Format.compact(top)),
              h.span.children(Format.compact(top / 2)),
              h.span.children("0"),
            ),
            ChartBars(h, { label: title }).children(
              steps.map((step) =>
                ChartBar(h, {
                  label: `${stepLabel(window, step.at)} UTC: ${Format.count(step.delivered)} delivered, ${Format.count(step.failed)} failed`,
                })
                  .key(DateTime.formatIso(step.at))
                  .children(
                    step.failed > 0 &&
                      ChartSegment(h, {
                        tone: "destructive",
                        share: share(step.failed),
                      }),
                    step.delivered > 0 &&
                      ChartSegment(h, {
                        tone: "default",
                        share: share(step.delivered),
                      }),
                  ),
              ),
            ),
            ChartXAxis(h).children(
              marks.map(
                (step, index) =>
                  step !== undefined &&
                  h.span
                    .key(String(index))
                    .class(cn(index % 2 === 1 && "max-sm:hidden"))
                    .children(stepLabel(window, step.at)),
              ),
              h.span.children("Now"),
            ),
          ),
        );
    };

    /**
     * What was delivered to each host, most failures first as the API
     * gives them. A destination is never named here: only its URL's host,
     * and for destinations routing no longer has, not even that.
     */
    const destinations = (activity: OperatorActivity) =>
      Card(h, { class: cn("overflow-hidden") }).children(
        CardHeader(h).children(CardTitle(h).children("Destinations")),
        activity.destinations.length === 0
          ? State(h, {
              title: "Nothing sent",
              text: `No delivery settled or was retried in ${chosen?.over ?? "the window"}.`,
            })
          : Table(h).children(
              TableHeader(h).children(
                h.tr.children(
                  // The object counts by destination, and a destination
                  // is shown by the host it has now: one pointed
                  // elsewhere since carries its earlier counts with it.
                  TableHead(h)
                    .attr(
                      "title",
                      "The host each destination has in routing now. A destination pointed at another host since carries its earlier counts with it.",
                    )
                    .children("Host"),
                  TableHead(h, { align: "end" }).children("Delivered"),
                  TableHead(h, { align: "end" }).children("Failed"),
                  TableHead(h, { align: "end", hideBelow: "sm" }).children(
                    "Retried",
                  ),
                ),
              ),
              TableBody(h).children(
                activity.destinations.map((destination) =>
                  TableRow(h)
                    .key(destination.host ?? "")
                    .children(
                      TableCell(h, { class: cn("max-w-60") })
                        .attr("title", destination.host ?? undefined)
                        .children(
                          destination.host === null
                            ? h.span
                                .class(cn("text-muted-foreground"))
                                .attr(
                                  "title",
                                  "Destinations its routing no longer has, whose address is not known now",
                                )
                                .children("No longer in routing")
                            : Code(h).children(destination.host),
                        ),
                      TableCell(h, {
                        align: "end",
                        class: cn("text-muted-foreground"),
                      }).children(Format.count(destination.delivered)),
                      TableCell(h, {
                        align: "end",
                        class: cn(
                          destination.failed > 0
                            ? "font-medium text-destructive"
                            : "text-muted-foreground",
                        ),
                      }).children(Format.count(destination.failed)),
                      TableCell(h, {
                        align: "end",
                        hideBelow: "sm",
                        class: cn("text-muted-foreground"),
                      }).children(Format.count(destination.retried)),
                    ),
                ),
              ),
            ),
      );

    const sources = (activity: OperatorActivity) =>
      Card(h, { class: cn("overflow-hidden") }).children(
        CardHeader(h).children(CardTitle(h).children("Sources")),
        activity.sources.length === 0
          ? State(h, {
              title: "Nothing received",
              text: `No webhook arrived in ${chosen?.over ?? "the window"}.`,
            })
          : Table(h).children(
              TableHeader(h).children(
                h.tr.children(
                  TableHead(h).children("Source"),
                  TableHead(h, { align: "end" }).children("Received"),
                  TableHead(h, { align: "end" }).children("Delivered"),
                  TableHead(h, { align: "end" }).children("Failed"),
                  TableHead(h, { align: "end", hideBelow: "sm" }).children(
                    "Retried",
                  ),
                ),
              ),
              TableBody(h).children(
                activity.sources.map((source) =>
                  TableRow(h)
                    .key(source.source ?? "")
                    .children(
                      TableCell(h, { class: cn("font-medium") }).children(
                        source.source === null
                          ? h.span
                              .class(cn("font-normal text-muted-foreground"))
                              .children("No source")
                          : source.source,
                      ),
                      TableCell(h, { align: "end" }).children(
                        Format.count(source.received),
                      ),
                      TableCell(h, {
                        align: "end",
                        class: cn("text-muted-foreground"),
                      }).children(Format.count(source.delivered)),
                      TableCell(h, {
                        align: "end",
                        class: cn(
                          source.failed > 0
                            ? "font-medium text-destructive"
                            : "text-muted-foreground",
                        ),
                      }).children(Format.count(source.failed)),
                      TableCell(h, {
                        align: "end",
                        hideBelow: "sm",
                        class: cn("text-muted-foreground"),
                      }).children(Format.count(source.retried)),
                    ),
                ),
              ),
            ),
      );

    /** How a source verifies, and in which mode when it only reports. */
    const verifiesAs = (source: OperatorSource) => {
      const scheme = Verification.schemeOf(source);
      return scheme === null
        ? h.span.class(cn("text-muted-foreground")).children("Not verified")
        : h.span.class(cn("inline-flex min-w-0 items-center gap-1.5")).children(
            h.span.class(cn("truncate")).children(scheme),
            source.verify?.mode === "report" &&
              Badge(h, { variant: "warning" })
                .attrs({
                  title:
                    "Report mode: what fails verification is delivered anyway.",
                  "data-slot": "report-mode",
                })
                .children("Report"),
          );
    };

    /** Whether it has a secret: the mark a source with none is given. */
    const secretMark = (source: OperatorSource) => {
      const state = Verification.secretState(source);
      const words = Verification.secretWords[state];
      return state === "unused"
        ? h.span
            .class(cn("text-muted-foreground"))
            .attr("title", words.title)
            .children("—")
        : Status(h, {
            class: cn(
              state === "set"
                ? undefined
                : state === "missing-held"
                  ? "font-medium text-destructive"
                  : "font-medium",
            ),
          })
            .attrs({ title: words.title, "data-secret": state })
            .children(
              Dot(h, {
                tone:
                  state === "set"
                    ? "success"
                    : state === "missing-held"
                      ? "destructive"
                      : "warning",
              }),
              words.label,
            );
    };

    const sourceRow = (source: OperatorSource) =>
      TableRow(h)
        .key(source.name)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div
                .class(cn("truncate font-medium"))
                .attr("title", source.name)
                .children(source.name),
              !source.inRouting &&
                h.div
                  .class(cn("truncate text-xs text-muted-foreground"))
                  .children("Not in routing"),
              // A phone has no room for how it verifies and its secret.
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(
                  source.verify === null
                    ? "Not verified"
                    : `${Verification.schemeOf(source)}${source.verify.mode === "report" ? ", report" : ""} · ${Verification.secretWords[Verification.secretState(source)].label}`,
                ),
            ),
          ),
          TableCell(h, { hideBelow: "sm" }).children(verifiesAs(source)),
          TableCell(h, { hideBelow: "sm" }).children(secretMark(source)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Format.count(source.counts.verified)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn(
              source.counts.failed > 0
                ? "font-medium text-destructive"
                : "text-muted-foreground",
            ),
          }).children(Format.count(source.counts.failed)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Format.count(source.counts.held)),
          TableCell(h, {
            align: "end",
            class: cn(
              source.heldNow.count > 0
                ? "font-medium text-destructive"
                : "text-muted-foreground",
            ),
          }).children(Verification.heldNowText(source.heldNow)),
        );

    const verificationContent = (overview: OperatorSources) => {
      const holding = Verification.holdingEverything(overview.sources);
      return overview.sources.length === 0
        ? TableFrame(h).children(
            State(h, {
              title: "No sources",
              text: "Its routing names none, and no webhook arrived in the last day.",
            }),
          )
        : [
            holding.length > 0 &&
              Banner(h, {
                variant: "destructive",
                class: cn("mb-4 items-start"),
              })
                .attr("data-slot", "no-secret")
                .children(
                  Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
                  h.span
                    .class(cn("min-w-0 flex-1"))
                    .children(
                      holding.length === 1
                        ? `${holding[0]?.name ?? "A source"} verifies with no secret: every webhook from it is held.`
                        : `${Format.count(holding.length)} sources verify with no secret: every webhook from them is held.`,
                    ),
                ),
            TableFrame(h).children(
              Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Source"),
                    TableHead(h, { hideBelow: "sm" }).children("Verifies as"),
                    TableHead(h, { hideBelow: "sm" }).children("Secret"),
                    TableHead(h, { align: "end", hideBelow: "md" }).children(
                      "Verified",
                    ),
                    TableHead(h, { align: "end", hideBelow: "md" }).children(
                      "Failed",
                    ),
                    TableHead(h, { align: "end", hideBelow: "md" })
                      .attr("title", "Of those that failed, those held")
                      .children("Held"),
                    TableHead(h, { align: "end" })
                      .attr(
                        "title",
                        "Held now, whenever they arrived: not delivered until checked again",
                      )
                      .children("Held now"),
                  ),
                ),
                TableBody(h).children(overview.sources.map(sourceRow)),
              ),
            ),
            overview.unlisted > 0 &&
              h.p
                .attr("data-slot", "unlisted-sources")
                .class(cn("mt-2 text-xs text-muted-foreground"))
                .children(
                  `And ${Format.count(overview.unlisted)} more ${overview.unlisted === 1 ? "source" : "sources"} webhooks came from in the last day, quieter than these.`,
                ),
          ];
    };

    const verification = () =>
      Section(h)
        .attr("data-slot", "verification")
        .children(
          SectionHeader(h, {
            title: "Verification",
            description:
              "How each source's webhooks are checked, and the verdicts over the last day. Whether a secret is set is shown, never the secret.",
          }),
          AsyncResult.match(h.queries.sources, {
            onInitial: () => TableFrame(h).children(Loading(h)),
            onFailure: (failed) =>
              TableFrame(h).children(
                Problem(
                  h,
                  failureOf(failed),
                  EnvironmentPageMessage.ClickedRetry(),
                ),
              ),
            onSuccess: ({ value }) => verificationContent(value),
          }),
        );

    const usageWords = Usage.wordsOf(usageWindow);

    const reported = (usage: OperatorEnvironmentUsage, name: string) =>
      Details(h, { class: cn("mt-4") }).children(
        Detail(h, {
          label: "Storage",
          value:
            usage.storage === null
              ? h.span
                  .class(cn("text-muted-foreground"))
                  .children("Not measured yet")
              : StorageUsed(h, {
                  of: name,
                  bytes: usage.storage.bytes,
                  limit: Usage.storageLimitBytes,
                  class: cn("max-w-md"),
                }),
          title:
            usage.storage === null
              ? undefined
              : `Measured ${Format.moment(usage.storage.readAt)}`,
        }),
        Detail(h, {
          label: "Last report",
          value:
            usage.lastReportAt === null
              ? "Never"
              : `${Format.ago(now, usage.lastReportAt)}, ${Format.moment(usage.lastReportAt)}`,
        }),
        usage.finalReportAt !== null &&
          Detail(h, {
            label: "Final report",
            value: `Sent as it was deleted, ${Format.moment(usage.finalReportAt)}`,
          }),
      );

    const usageContent = (usage: OperatorEnvironmentUsage, name: string) => [
      UsageFigures(h, {
        totals: usage.totals,
        previous: usage.previousTotals,
        words: usageWords,
      }),
      UsageChart(h, {
        series: usage.series,
        grain: usage.grain,
        words: usageWords,
        class: cn("mb-0"),
      }),
      reported(usage, name),
    ];

    const usageHeader = () =>
      SectionHeader(h, {
        title: "Usage",
        description: `What it reported over ${usageWords.over}, by day: the totals it sends every few minutes, kept for good. Activity is read live, so its newest minutes may not be here yet.`,
      });

    const usageSection = (name: string) =>
      Section(h)
        .attr("data-slot", "usage")
        .children(
          usageHeader(),
          AsyncResult.match(h.queries.usage, {
            onInitial: () => TableFrame(h).children(Loading(h)),
            onFailure: (failed) => {
              const failure = failureOf(failed);
              return TableFrame(h).children(
                failure?.reason === "not-found"
                  ? State(h, {
                      title: "Nothing reported yet",
                      text: "An environment reports what it counted a few minutes after it first receives a webhook.",
                    })
                  : Problem(
                      h,
                      failure,
                      EnvironmentPageMessage.ClickedRetryUsage(),
                    ),
              );
            },
            onSuccess: ({ value }) => usageContent(value, name),
          }),
        );

    const deliveryRow = (delivery: OperatorDelivery) =>
      TableRow(h)
        .key(delivery.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              DeliveryState(h, delivery, now),
              // A phone has no room for the source and the host.
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(
                  `${delivery.source ?? "No source"} → ${delivery.destinationHost ?? "no host"}`,
                ),
            ),
          ),
          TableCell(h, { hideBelow: "sm" }).children(
            delivery.source === null
              ? h.span.class(cn("text-muted-foreground")).children("None")
              : Badge(h).children(delivery.source),
          ),
          TableCell(h, { hideBelow: "sm" })
            .attr("title", delivery.destinationHost ?? undefined)
            .children(
              delivery.destinationHost === null
                ? h.span.class(cn("text-muted-foreground")).children("No host")
                : Code(h).children(delivery.destinationHost),
            ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(via[delivery.via]),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(String(delivery.attemptCount)),
          TableCell(h).children(LastResponse(h, delivery)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(delivery.createdAt))
            .children(Format.ago(now, delivery.createdAt)),
        );

    /** The first page of its deliveries, in the state shown. */
    const newestHref = (status: DeliveryStatus | undefined) =>
      href(
        AdminRoute.Environment({
          params: route.params,
          search: { window, status },
        }),
      );

    const deliveries = () => {
      const { status, before } = route.search;
      return Section(h)
        .attr("id", "deliveries")
        .children(
          SectionHeader(h, {
            title: "Deliveries",
            description:
              "Newest first, whatever the window. Of where each went, only the host is shown; no body or header ever is.",
          }),
          FilterBar(h).children(
            Filter(h, {
              key: "deliveries-state",
              props: {
                label: "State",
                value: status ?? "",
                choices: states.map((each) => ({
                  value: each.status ?? "",
                  label: each.label,
                })),
              },
              onEmit: {
                Picked: ({ value }) =>
                  EnvironmentPageMessage.PickedDeliveriesState({ value }),
              },
            }),
          ),
          TableFrame(h).children(
            AsyncResult.match(h.queries.deliveries, {
              onInitial: () => Loading(h),
              onFailure: (failed) => Problem(h, failureOf(failed)),
              onSuccess: ({ value: page }) =>
                page.items.length === 0
                  ? before !== undefined
                    ? // A page that emptied while it was shown (its last
                      // pending delivery settled) still leads back.
                      [
                        State(h, {
                          title: "No older deliveries",
                          text: "Nothing is left on this page. Go back to the newest.",
                        }),
                        Pager(h, { newest: newestHref(status), older: null }),
                      ]
                    : status !== undefined
                      ? State(h, {
                          title: "No deliveries match",
                          text: "Try another state above.",
                        })
                      : State(h, {
                          title: "No deliveries yet",
                          text: "A delivery is made for each destination a request's source is connected to.",
                        })
                  : [
                      Table(h).children(
                        TableHeader(h).children(
                          h.tr.children(
                            TableHead(h).children("Status"),
                            TableHead(h, { hideBelow: "sm" }).children(
                              "Source",
                            ),
                            TableHead(h, { hideBelow: "sm" }).children(
                              "Destination",
                            ),
                            TableHead(h, { hideBelow: "md" }).children(
                              "Sent by",
                            ),
                            TableHead(h, {
                              align: "end",
                              hideBelow: "md",
                            }).children("Attempts"),
                            TableHead(h).children("Last response"),
                            TableHead(h, { align: "end" }).children("When"),
                          ),
                        ),
                        TableBody(h).children(page.items.map(deliveryRow)),
                      ),
                      Pager(h, {
                        newest:
                          before === undefined ? null : newestHref(status),
                        older:
                          page.next === null
                            ? null
                            : href(
                                AdminRoute.Environment({
                                  params: route.params,
                                  search: { window, status, before: page.next },
                                }),
                              ),
                      }),
                    ],
            }),
          ),
        );
    };

    const keyRow = (key: ApiKey) =>
      TableRow(h)
        .key(key.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div
              .class(cn("min-w-0 leading-snug"))
              .children(
                h.div
                  .class(cn("truncate font-medium"))
                  .attr("title", key.name)
                  .children(key.name),
                h.div
                  .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                  .children(
                    `${key.hint}… · ${key.lastUsedAt === null ? "never used" : `used ${Format.ago(now, key.lastUsedAt)}`}`,
                  ),
              ),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(`${key.hint}…`)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(key.createdAt))
            .children(Format.day(key.createdAt)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(
            key.lastUsedAt === null ? "Never" : Format.ago(now, key.lastUsedAt),
          ),
          TableCell(h).children(
            key.revokedAt === null
              ? Status(h).children(Dot(h, { tone: "success" }), "Active")
              : Status(h, { class: cn("text-muted-foreground") })
                  .attr("title", Format.moment(key.revokedAt))
                  .children(
                    Dot(h, { tone: "none" }),
                    `Revoked ${Format.day(key.revokedAt)}`,
                  ),
          ),
          TableCell(h, { align: "end", class: cn("w-0 py-1.5") }).children(
            key.revokedAt === null &&
              Button(h, {
                variant: "destructive-outline",
                size: "sm",
                onPress: EnvironmentPageMessage.ClickedRevokeKey({
                  keyId: key.id,
                }),
              })
                .attr("aria-label", `Revoke ${key.name}`)
                .children("Revoke"),
          ),
        );

    const keys = (environment: OperatorEnvironment) =>
      Section(h).children(
        SectionHeader(h, {
          title: "API keys",
          description:
            "Newest first. Revoking one stops whatever uses it at once; its owners can make another.",
        }),
        TableFrame(h).children(
          environment.record.keys.length === 0
            ? State(h, {
                title: "No API keys",
                text: "Nobody has made a key for this environment.",
              })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Name"),
                    TableHead(h, { hideBelow: "sm" }).children("Key"),
                    TableHead(h, { align: "end", hideBelow: "md" }).children(
                      "Created",
                    ),
                    TableHead(h, { align: "end", hideBelow: "sm" }).children(
                      "Last used",
                    ),
                    TableHead(h).children("State"),
                    TableHead(h, { align: "end" }).children(
                      h.span.class(cn("sr-only")).children("Revoke"),
                    ),
                  ),
                ),
                TableBody(h).children(environment.record.keys.map(keyRow)),
              ),
        ),
      );

    const dialogs = (environment: OperatorEnvironment) => {
      const { name, slug } = environment.record.environment;
      const revoking =
        model.revoking === null
          ? undefined
          : environment.record.keys.find((key) => key.id === model.revoking);
      const cancel = EnvironmentPageMessage.CancelledAction();
      return [
        ReasonDialog(h, {
          key: "suspend",
          open: model.asking === "suspend",
          title: `Suspend ${name}?`,
          description: "Its webhooks stop until an operator resumes it.",
          points: [
            "Webhooks sent to its address are refused with 403 and not stored.",
            "Nothing is sent, to a destination or to a machine listening.",
            "Its tenants can still sign in and read what it holds.",
            "A sender that retries delivers once it is resumed; one that does not retry loses what it sent meanwhile.",
          ],
          confirm: "Suspend environment",
          reason: "required",
          destructive: true,
          busy: h.isRunning(SuspendEnvironment),
          error: model.asking === "suspend" ? model.error : null,
          onSubmit: (reason) =>
            EnvironmentPageMessage.SubmittedSuspendForm({ reason }),
          onCancel: cancel,
        }),
        ReasonDialog(h, {
          key: "resume",
          open: model.asking === "resume",
          title: `Resume ${name}?`,
          description: "It takes webhooks again, and sends what it holds.",
          points: [
            "Webhooks sent to its address are accepted again.",
            "What was pending goes out, to its destinations and to a machine listening.",
            "A delivery for a listening machine that is more than an hour old is failed, as it would have been.",
          ],
          confirm: "Resume environment",
          reason: "required",
          busy: h.isRunning(ResumeEnvironment),
          error: model.asking === "resume" ? model.error : null,
          onSubmit: (reason) =>
            EnvironmentPageMessage.SubmittedResumeForm({ reason }),
          onCancel: cancel,
        }),
        ReasonDialog(h, {
          key: "delete",
          open: model.asking === "delete",
          title: `Delete ${name} for good?`,
          description: "This cannot be undone.",
          points: [
            "Every request, delivery and attempt it holds is destroyed.",
            "Its API keys stop working, and its address answers as one nobody has.",
            "Its workspace and the workspace's other environments are not touched.",
          ],
          confirm: "Delete environment",
          reason: "required",
          destructive: true,
          busy: h.isRunning(DeleteEnvironment),
          error: model.asking === "delete" ? model.error : null,
          confirmation: {
            label: "To confirm, type its slug",
            expected: slug,
            typed: model.typedSlug,
            onInput: (value) =>
              EnvironmentPageMessage.UpdatedDeleteSlug({ value }),
          },
          onSubmit: (reason) =>
            EnvironmentPageMessage.SubmittedDeleteForm({ reason }),
          onCancel: cancel,
        }),
        ReasonDialog(h, {
          key: "revoke",
          open: model.revoking !== null,
          title: `Revoke the key "${revoking?.name ?? "this key"}"?`,
          description:
            "Whatever uses it stops working at once. A revoked key cannot be brought back; the environment's owners can make another.",
          confirm: "Revoke key",
          reason: "required",
          destructive: true,
          busy: h.isRunning(RevokeKey),
          error: model.revoking !== null ? model.error : null,
          onSubmit: (reason) =>
            EnvironmentPageMessage.SubmittedRevokeForm({ reason }),
          onCancel: cancel,
        }),
      ];
    };

    /**
     * Who suspended it and why: the suspend in the log that made the pause
     * it is under now. Nothing while that is read, or if the log has none
     * that could have.
     */
    const suspendedByLine = (since: DateTime.Utc | null) => {
      const result = h.queries.suspension;
      const last =
        since !== null && AsyncResult.isSuccess(result)
          ? suspendedBy(result.value.items, since)
          : undefined;
      return (
        last !== undefined &&
        h.p
          .class(cn("mt-0.5"))
          .attr("data-slot", "suspended-by")
          .children(
            last.reason === null
              ? `By ${last.operatorEmail}.`
              : `By ${last.operatorEmail}: ${last.reason}`,
          )
      );
    };

    const loaded = (environment: OperatorEnvironment) => {
      const { record, activity } = environment;
      return [
        crumbs(record.workspace, record.environment.name),
        PageHeader(h, {
          title: record.environment.name,
          beside: environment.suspended && SuspendedBadge(h),
          actions: h.div
            .class(cn("flex flex-wrap items-center gap-2"))
            .children(
              environment.suspended
                ? Button(h, {
                    onPress: EnvironmentPageMessage.ClickedResume(),
                  }).children("Resume")
                : Button(h, {
                    variant: "outline",
                    onPress: EnvironmentPageMessage.ClickedSuspend(),
                  }).children("Suspend"),
              Button(h, {
                variant: "destructive-outline",
                onPress: EnvironmentPageMessage.ClickedDelete(),
              }).children("Delete"),
            ),
        }),
        environment.suspended &&
          Banner(h, { variant: "destructive", class: cn("items-start") })
            .attr("role", "status")
            .attr("data-slot", "suspended-banner")
            .children(
              Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
              h.div
                .class(cn("min-w-0 flex-1"))
                .children(
                  h.strong
                    .class(cn("font-semibold"))
                    .children(
                      environment.suspendedAt === null
                        ? "Suspended"
                        : `Suspended ${Format.ago(now, environment.suspendedAt)}, since ${Format.moment(environment.suspendedAt)}`,
                    ),
                  suspendedByLine(environment.suspendedAt),
                  h.p
                    .class(cn("mt-0.5 text-muted-foreground"))
                    .children(
                      "Webhooks to its address are refused with 403 and nothing is sent. Its tenants can still read what it holds. Resume it to send what is pending.",
                    ),
                ),
            ),
        facts(environment),
        Section(h).children(
          SectionHeader(h, {
            title: "Activity",
            description: `${Format.moment(activity.from)} to ${Format.moment(activity.until)}`,
            actions: [
              Live(h),
              Segmented(h, { label: "Window" }).children(
                windows.map((each) =>
                  SegmentedLink(h, {
                    href: href(
                      AdminRoute.Environment({
                        params: route.params,
                        // The deliveries below are whatever the window:
                        // another window keeps their state and their page.
                        search: {
                          window: each.window,
                          status: route.search.status,
                          before: route.search.before,
                        },
                      }),
                    ),
                    current: each.window === window,
                  })
                    .key(each.window)
                    .children(each.label),
                ),
              ),
            ],
          }),
          tiles(activity),
          chart(activity),
        ),
        Section(h).children(
          h.div
            .class(cn("grid gap-4 md:grid-cols-2"))
            .children(sources(activity), destinations(activity)),
        ),
        verification(),
        usageSection(record.environment.name),
        deliveries(),
        keys(environment),
        History(h, {
          result: h.queries.history,
          now,
          log: historyHref({
            kind: "environment",
            id: record.environment.id,
          }),
          noun: "environment",
        }),
        ...dialogs(environment),
      ];
    };

    return Page(h, { width: "full" }).children(
      AsyncResult.match(h.queries.environment, {
        onInitial: () => [crumbs(null, "Environment"), Loading(h)],
        onFailure: (failed) => {
          const failure = failureOf(failed);
          if (failure?.reason !== "not-found") {
            return [
              crumbs(null, "Environment"),
              TableFrame(h).children(
                Problem(h, failure, EnvironmentPageMessage.ClickedRetry()),
              ),
            ];
          }
          // Gone from the directory, but the ledger may still hold what it
          // used: a deleted environment's usage is shown under the notice.
          // Only when the ledger has answered that it never heard of it
          // either is there no such environment; until then the Usage
          // section says it is reading, or that it could not, with a retry.
          const usage = AsyncResult.isSuccess(h.queries.usage)
            ? h.queries.usage.value
            : undefined;
          const unheardOf =
            AsyncResult.isFailure(h.queries.usage) &&
            failureOf(h.queries.usage)?.reason === "not-found";
          const workspaceId = usage?.workspaceId ?? null;
          return [
            crumbs(null, "Environment"),
            TableFrame(h).children(
              State(h, {
                alert: true,
                title: unheardOf
                  ? "No such environment"
                  : usage === undefined
                    ? "Not in the directory"
                    : "This environment was deleted",
                text: unheardOf
                  ? "It does not exist, or it was deleted."
                  : usage === undefined
                    ? "It does not exist, or it was deleted. What it used, if anything, is read from the usage ledger, below."
                    : usage.finalReportAt === null
                      ? "The directory no longer has it. What it used is kept, below."
                      : `It was deleted ${Format.moment(usage.finalReportAt)}. What it used is kept, below.`,
                action: h.a
                  .class(buttonVariants({ variant: "outline", size: "sm" }))
                  .attr(
                    "href",
                    workspaceId === null ? list : workspaceHref(workspaceId),
                  )
                  .children(
                    workspaceId === null
                      ? "Open Workspaces"
                      : "Open its workspace",
                  ),
              }),
            ),
            !unheardOf &&
              usageSection(
                Format.shortId(
                  usage?.environmentId ?? route.params.environmentId,
                ),
              ),
          ];
        },
        onSuccess: ({ value }) => loaded(value),
      }),
    );
  },
});

export const EnvironmentPage = EnvironmentPageNoDeps.pipe(
  Component.provide([
    GetEnvironment.layer,
    GetEnvironmentUsage.layer,
    GetEnvironmentSources.layer,
    ReadEnvironmentUsageAgain.layer,
    ListEnvironmentDeliveries.layer,
    ListLog.layer,
    SuspendEnvironment.layer,
    ResumeEnvironment.layer,
    DeleteEnvironment.layer,
    RevokeKey.layer,
    ReadEnvironmentAgain.layer,
  ]),
);
