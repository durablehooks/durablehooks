/**
 * One request: what was received, exactly as it arrived, and its timeline
 * (docs/timeline.md): the pipeline, where it got to and where it stopped;
 * the timeline's card, a row per stage and a lane per delivery on one time
 * axis; below it what is chosen there, a stage's detail or an attempt's;
 * and the body and headers as they came.
 *
 * What is chosen is in the address (`?step=verify`, `?attempt=att_...`),
 * so it can be linked to; nothing chosen opens on the first thing that
 * went wrong, or else on the last attempt (`Timeline.choiceOf`). An
 * attempt is read whole only once it is chosen. A delivery waiting for its
 * next attempt counts down to it, once a second, only while one does.
 *
 * It is where a person replays by hand: the request, to wherever routing
 * sends its source now, or one delivery of it, from an attempt's detail.
 * Either is another attempt at the same delivery, never a copy.
 *
 * The Verify stage's detail is what the Verification card was
 * (docs/signatures.md, "The dashboard"): the verdict as a sentence, every
 * check step by step, and on a failure why, the provider's hint and what
 * to do. A held request was given no delivery, and says so where its
 * lanes would be; it is checked again (**Check again**, the single-request
 * endpoint), never replayed, which the API refuses: a replay never goes
 * round the check. What checking again did is said in the endpoint's own
 * four outcomes, until the page is left. A test event says it is one.
 * Where a secret is what puts a failure right, the Verify stage's detail
 * also tests one on the request in the page (`TrySecret`), under the
 * provider it was checked as.
 *
 * It is drawn in two places (`layout`): on the request's own page, and in
 * the panel beside the Requests and Deliveries lists (`#ui/split`), which
 * shows the same parts, with the same queries, Commands and rules, laid
 * out for its width: a bar with the identifier, its own page and a close,
 * a compact head, then the same timeline, what is chosen on it, and the
 * body and headers. Which request a list has open is the list's (its
 * address), and the panel only says it was asked to close (`Closed`).
 * What is chosen on its timeline is the panel's own (`picked`), since the
 * list's address names only the request; its own page opens on it.
 */
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import type { Timeline as TimelineData } from "@durablehooks/api/Timeline";
import {
  type RequestDetail,
  RequestVerification,
} from "@durablehooks/api/Verdicts";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Tabs } from "@effect/ui-kit";
import { DateTime, Effect, Layer, Schema, Stream } from "effect";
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
import { Code, CodeBlock, Method, syntax } from "#ui/code";
import * as Icons from "#ui/icons";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Fact, Facts, Key, KeyValues, Value } from "#ui/list";
import { Page, PageHeader } from "#ui/page";
import { SplitPanelBar, SplitPanelBody } from "#ui/split";
import { Loading, Note, State } from "#ui/state";
import { Dot } from "#ui/status";
import { TabsIndicator, TabsList, TabsPanel, TabsTab } from "#ui/tabs";
import { AttemptCard } from "../../components/AttemptDetail.ts";
import { Copyable } from "../../components/Copyable.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Freshness, Problem } from "../../components/Parts.ts";
import { ProviderName } from "../../components/Provider.ts";
import { layout, Pipeline, TimelineCard } from "../../components/Timeline.ts";
import {
  CheckSteps,
  Reason,
  TestMark,
  VerdictMark,
} from "../../components/Verification.ts";
import * as CheckAgain from "../../domain/CheckAgain.ts";
import * as Curl from "../../domain/Curl.ts";
import * as Json from "../../domain/Json.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as Words from "../../domain/Timeline.ts";
import * as Verdict from "../../domain/Verdict.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetAttempt } from "../../queries/GetAttempt.ts";
import { GetRequest } from "../../queries/GetRequest.ts";
import { GetTimeline, requestOwn } from "../../queries/GetTimeline.ts";
import { ListMembers } from "../../queries/ListMembers.ts";
import {
  DeliveriesTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { AppRoute, href, TimelineStep } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { EditAndSend } from "./EditAndSend.ts";
import { TrySecret } from "./TrySecret.ts";

const RequestRoute = AppRoute.subset(["Request"]);

const Pane = Schema.Literals(["body", "headers"]);

/** Where it is drawn: on its own page, or in the panel beside a list. */
export const RequestLayout = Schema.Literals(["page", "panel"]);
export type RequestLayout = typeof RequestLayout.Type;

/** What is chosen on the timeline, as the address says it. */
const Picked = Schema.Struct({
  step: Schema.optional(TimelineStep),
  attempt: Schema.optional(AttemptId),
});

export const RequestPageEvents = UiSchema.TaggedEnum({
  /** The panel's close was pressed: the list closes it. */
  Closed: {},
  /** In the panel, another request is to be opened beside the list. */
  Opened: { requestId: RequestId },
});

export const RequestPageMessage = UiSchema.TaggedEnum({
  ClickedClose: {},
  ClickedPane: { pane: Pane },
  ClickedReplayRequest: {},
  /** How many deliveries the replay reached: none when routing sent it nowhere. */
  SucceededReplayRequest: { replayed: Schema.Int },
  FailedReplayRequest: { message: Schema.String },
  ClickedReplayDelivery: { deliveryId: DeliveryId },
  FailedReplayDelivery: { deliveryId: DeliveryId, message: Schema.String },
  ClickedCheckAgain: {},
  /** The secret tried on the card passed, and is now the source's: check again. */
  SavedTrySecret: {},
  SucceededCheckRequest: { check: RequestCheck },
  FailedCheckRequest: { message: Schema.String },
  /** A stage of the timeline was chosen. */
  ChoseStep: { step: TimelineStep },
  /** An attempt was chosen, or a run of them by its first. */
  ChoseAttempt: { attemptId: AttemptId },
  /** Edit and send made a new request: open it. */
  SentEdited: { requestId: RequestId },
  /**
   * A second passed while a delivery counts down to its next attempt.
   * Once a second, so the devtools leave it out (`DevTools.ts`).
   */
  Ticked: { now: Schema.DateTimeUtc },
});

const isPane = Schema.is(Pane);

/**
 * The arguments of a command on this page: the request, and whether what
 * it changes is pushed to the page (`WatchRules.pushes`). While it is,
 * the page reads the change it is pushed, in turn, and the command
 * invalidates nothing; otherwise it reads the lists and this request's
 * timeline again, so the person sees what they did at once.
 */
const onRequest = {
  environmentId: EnvironmentId,
  requestId: RequestId,
  pushed: Schema.Boolean,
};

/**
 * Replays the request to wherever routing sends its source now: each
 * delivery it has to a destination routing names is attempted again, and
 * one it has none for is made.
 */
export class ReplayRequest extends Command.Service<ReplayRequest>()(
  "requests/ReplayRequest",
  {
    args: onRequest,
    success: RequestPageMessage,
    invalidates: ({ environmentId, requestId, pushed }) =>
      unlessPushed(pushed, [
        DeliveriesTag,
        ...requestOwn(environmentId, [requestId]),
      ]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, requestId }) =>
        api.requests
          .replay({ params: { environmentId, requestId }, payload: {} })
          .pipe(
            Effect.match({
              onSuccess: (replayed) =>
                RequestPageMessage.SucceededReplayRequest({
                  replayed: replayed.length,
                }),
              onFailure: (error) =>
                RequestPageMessage.FailedReplayRequest({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Replays one delivery: another attempt at it, whatever its status. Runs
 * of different deliveries are apart, so each card's button says only
 * whether its own is running.
 */
export class ReplayDelivery extends Command.Service<ReplayDelivery>()(
  "deliveries/ReplayDelivery",
  {
    args: { ...onRequest, deliveryId: DeliveryId },
    success: Schema.Union([RequestPageMessage, Component.Noop]),
    group: ["deliveryId"],
    invalidates: ({ environmentId, requestId, pushed }) =>
      unlessPushed(pushed, [
        DeliveriesTag,
        ...requestOwn(environmentId, [requestId]),
      ]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, deliveryId }) =>
        api.deliveries.replay({ params: { environmentId, deliveryId } }).pipe(
          Effect.match({
            // What it now is, the timeline's read again shows.
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              RequestPageMessage.FailedReplayDelivery({
                deliveryId,
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Checks a held request again, with what its source says now and its
 * timestamp read against when it arrived: delivered if it passes, or if
 * its source no longer holds what fails. One not held is left alone. Its
 * verdict and its deliveries change, so both are read again, unless the
 * change is pushed.
 */
export class CheckRequest extends Command.Service<CheckRequest>()(
  "requests/CheckRequest",
  {
    args: onRequest,
    success: RequestPageMessage,
    invalidates: ({ environmentId, requestId, pushed }) =>
      unlessPushed(pushed, [
        VerificationTag,
        DeliveriesTag,
        ...requestOwn(environmentId, [requestId]),
      ]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, requestId }) =>
        api.requests.verify({ params: { environmentId, requestId } }).pipe(
          Effect.match({
            onSuccess: (check) =>
              RequestPageMessage.SucceededCheckRequest({ check }),
            onFailure: (error) =>
              RequestPageMessage.FailedCheckRequest({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** A command's arguments, on the request shown. */
const onThis = (props: {
  readonly route: {
    readonly params: {
      readonly environmentId: EnvironmentId;
      readonly requestId: RequestId;
    };
  };
  readonly freshness: WatchRules.Freshness;
}) => ({
  environmentId: props.route.params.environmentId,
  requestId: props.route.params.requestId,
  pushed: WatchRules.pushes(props.freshness),
});

/**
 * What is chosen on the timeline: the address's on the request's own page,
 * the panel's own beside a list.
 */
const pickedOf = (
  props: {
    readonly layout: RequestLayout;
    readonly route: { readonly search: typeof Picked.Type };
  },
  model: { readonly picked: typeof Picked.Type },
): typeof Picked.Type =>
  props.layout === "page" ? props.route.search : model.picked;

/**
 * Whether a secret could be tried on the request: it failed for a reason
 * a secret puts right, and has a source to set one for. A test event is
 * signed by Durablehooks with the source's own secret, so is not.
 */
const mayTry = (request: RequestDetail): boolean => {
  const reason =
    request.verification === null
      ? undefined
      : Verdict.reasonOf(request.verification.check);
  return (
    reason !== undefined &&
    Verdict.secretCouldFix(reason) &&
    request.source !== null &&
    !request.test
  );
};

/** Whether a timeline has a delivery counting down to its next attempt. */
const countsDown = (timeline: TimelineData): boolean =>
  timeline.lanes.some((lane) => Words.nextOf(lane) !== undefined);

/** The timeline, once it has been read. */
const timelineOf = (
  result: AsyncResult.AsyncResult<TimelineData, Failure.Failure>,
): TimelineData | undefined =>
  AsyncResult.isSuccess(result) ? result.value : undefined;

export const RequestPageNoDeps = Html.component({
  name: "RequestPage",
  props: Schema.Struct({
    route: RequestRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off: its commands say `--local`. */
    local: Schema.Boolean,
    /**
     * Whether what happens is pushed, said in the timeline's head. While
     * Live, what a command here changes is pushed, and read in turn.
     */
    freshness: WatchRules.Freshness,
    /**
     * The workspace the environment is in, whose members are named as who
     * replayed; `null` with sign-in off, where there are none to read.
     */
    workspaceId: Schema.NullOr(WorkspaceId),
    layout: RequestLayout,
  }),
  model: Schema.Struct({
    /** What the last check again did, until the page is left. */
    checked: Schema.NullOr(RequestCheck),
    /**
     * The verdict the page showed when Check again was pressed, which is
     * what the check is said against: a request held again is stored with
     * its new verdict, and read again with it at once (pushed while Live,
     * invalidated otherwise), so the verdict shown by the time the answer
     * is drawn is already the new one, and every check would read as
     * having failed the same way.
     */
    checkedFrom: Schema.NullOr(RequestVerification),
    /** Why the last check again could not be made. */
    checkError: Schema.NullOr(Schema.String),
    pane: Pane,
    /** Why replaying the request failed, until it is replayed again. */
    replayError: Schema.NullOr(Schema.String),
    /** The last replay of the request reached no destination. */
    replayedNowhere: Schema.Boolean,
    /** Why replaying one delivery failed, and which. */
    deliveryError: Schema.NullOr(
      Schema.Struct({ deliveryId: DeliveryId, message: Schema.String }),
    ),
    /** The countdown's clock, a second at a time, while one counts down. */
    clock: Schema.NullOr(Schema.DateTimeUtc),
    /** In the panel, what is chosen on the timeline (`pickedOf`). */
    picked: Picked,
  }),
  message: RequestPageMessage,
  events: RequestPageEvents,
  restore: (model) => ({ ...model, clock: null }),
  queries: {
    request: { query: GetRequest, args: ({ props }) => props.route.params },
    timeline: {
      query: GetTimeline,
      args: ({ props }) => props.route.params,
    },
    // Read only once an attempt is chosen, by the address or by default.
    attempt: {
      query: GetAttempt,
      // Another attempt chosen shows Loading, never the last one's answer
      // under the new one's head.
      dropPrevious: true,
      args: ({ props, model, queries }) => {
        const timeline = timelineOf(queries.timeline);
        if (timeline === undefined) return undefined;
        const choice = Words.choiceOf(timeline, pickedOf(props, model));
        if (choice._tag !== "Attempt") return undefined;
        const found = Words.findAttempt(timeline, choice.attemptId);
        return found === undefined
          ? undefined
          : {
              environmentId: props.route.params.environmentId,
              deliveryId: found.lane.deliveryId,
              attemptId: choice.attemptId,
            };
      },
    },
    // Only to name who replayed or checked again, when a member did.
    members: {
      query: ListMembers,
      args: ({ props, queries }) => {
        const timeline = timelineOf(queries.timeline);
        return props.workspaceId === null ||
          timeline === undefined ||
          !Words.labels(timeline).some(Words.namesMember)
          ? undefined
          : { workspaceId: props.workspaceId };
      },
    },
  },
}).make({
  init: () => ({
    checked: null,
    checkedFrom: null,
    checkError: null,
    pane: "body" as const,
    replayError: null,
    replayedNowhere: false,
    deliveryError: null,
    clock: null,
    picked: {},
  }),
  update: {
    ClickedClose: ($) => $.emit(RequestPageEvents.Closed()),
    ClickedPane: ($, { pane }) => $.evolve({ pane }),
    ClickedReplayRequest: ($) =>
      $.evolve({ replayError: null, replayedNowhere: false }).run(
        ReplayRequest.make(onThis($.props)),
      ),
    SucceededReplayRequest: ($, { replayed }) =>
      $.evolve({ replayedNowhere: replayed === 0 }),
    FailedReplayRequest: ($, { message }) => $.evolve({ replayError: message }),
    ClickedReplayDelivery: ($, { deliveryId }) =>
      $.evolve({ deliveryError: null }).run(
        ReplayDelivery.make({ ...onThis($.props), deliveryId }),
      ),
    FailedReplayDelivery: ($, { deliveryId, message }) =>
      $.evolve({ deliveryError: { deliveryId, message } }),
    ClickedCheckAgain: ($) =>
      $.evolve({
        checked: null,
        checkedFrom: AsyncResult.isSuccess($.queries.request)
          ? $.queries.request.value.verification
          : null,
        checkError: null,
      }).run(CheckRequest.make(onThis($.props))),
    // As Check again does, once the secret that passed is set.
    SavedTrySecret: ($) =>
      $.evolve({
        checked: null,
        checkedFrom: AsyncResult.isSuccess($.queries.request)
          ? $.queries.request.value.verification
          : null,
        checkError: null,
      }).run(CheckRequest.make(onThis($.props))),
    SucceededCheckRequest: ($, { check }) => $.evolve({ checked: check }),
    FailedCheckRequest: ($, { message }) => $.evolve({ checkError: message }),
    // What is chosen is the address's: a link opens on it, and choosing
    // again replaces it rather than piling up history. In the panel the
    // address is the list's, so the panel keeps it.
    ChoseStep: ($, { step }) =>
      $.props.layout === "panel"
        ? $.evolve({ picked: { step } })
        : $.run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { step, attempt: undefined },
              { history: "replace" },
            ).pipe(Command.asNoop),
          ),
    ChoseAttempt: ($, { attemptId }) =>
      $.props.layout === "panel"
        ? $.evolve({ picked: { attempt: attemptId } })
        : $.run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { attempt: attemptId, step: undefined },
              { history: "replace" },
            ).pipe(Command.asNoop),
          ),
    Ticked: ($, { now }) => $.evolve({ clock: now }),
    // The test event is a request of its own: on the page, its page; in
    // the panel, beside the list, which owns which request is open.
    SentEdited: ($, { requestId }) =>
      $.props.layout === "panel"
        ? $.emit(RequestPageEvents.Opened({ requestId }))
        : $.run(
            Router.push(
              AppRoute,
              AppRoute.Request({
                params: {
                  environmentId: $.props.route.params.environmentId,
                  requestId,
                },
              }),
            ).pipe(Command.asNoop),
          ),
  },
  // The countdown ticks only while a delivery waits for its next attempt.
  subscriptions: ({ queries }) => {
    const timeline = timelineOf(queries.timeline);
    return [
      timeline !== undefined &&
        countsDown(timeline) &&
        Subscription.make(
          "countdown",
          Stream.tick("1 second").pipe(
            Stream.mapEffect(() => DateTime.now),
            Stream.map((now) => RequestPageMessage.Ticked({ now })),
          ),
        ),
    ];
  },
  // In a panel the document is still the list's.
  head: ({ props }) =>
    props.layout === "page" ? [Head.title(props.route.params.requestId)] : [],
  view: (h, model) => {
    const { route, ingest, local, freshness } = h.props;
    const { environmentId, requestId } = route.params;
    const inPanel = h.props.layout === "panel";
    const picked = pickedOf(h.props, model);
    const requests = href(AppRoute.Requests({ params: { environmentId } }));
    const connections = href(
      AppRoute.Connections({ params: { environmentId } }),
    );
    // The countdown's clock, or the page's, whichever is later.
    const now =
      model.clock !== null && DateTime.isGreaterThan(model.clock, h.props.now)
        ? model.clock
        : h.props.now;
    const timeline = timelineOf(h.queries.timeline);
    const names: Words.Names = new Map(
      AsyncResult.isSuccess(h.queries.members)
        ? h.queries.members.value.map((member) => [member.userId, member.name])
        : [],
    );
    const choose = (choice: Words.Choice) =>
      choice._tag === "Step"
        ? RequestPageMessage.ChoseStep({ step: choice.step })
        : RequestPageMessage.ChoseAttempt({ attemptId: choice.attemptId });

    /** A line in the place of a body there is nothing to show of. */
    const note = (text: string) => Note(h).children(text);

    const body = (request: RequestDetail) => {
      const shown = Json.show(request.body);
      switch (shown._tag) {
        case "Empty":
          return note("The request had no body.");
        case "Binary":
          return note(
            `${Format.bytes(shown.size)} that are not text. The CLI prints them as base64: dh requests get ${request.id} --json`,
          );
        case "Json":
          return CodeBlock(h).children(
            shown.tokens.map((token, index) =>
              token.kind === "space"
                ? token.text
                : h.span
                    .key(String(index))
                    .class(cn(syntax[token.kind]))
                    .children(token.text),
            ),
          );
        case "Text":
          return [
            CodeBlock(h).children(shown.text),
            shown.cut &&
              note(
                `Only the first ${Format.count(Json.maxShown)} characters are shown.`,
              ),
          ];
      }
    };

    const headers = (request: RequestDetail) =>
      KeyValues(h).children(
        Object.entries(request.headers)
          .sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([name, value]) => [
            Key(h).key(`${name}:name`).children(name),
            Value(h).key(`${name}:value`).attr("title", value).children(value),
          ]),
      );

    /**
     * The request as it arrived, in two panes. The tabs sit in the card's
     * head, and the line under the current one lies on the head's own rule.
     */
    const received = (request: RequestDetail) =>
      Tabs(h, {
        props: {
          value: model.pane,
          tabs: Pane.literals.map((value) => ({ value })),
        },
        onEmit: {
          Selected: ({ value }) =>
            isPane(value)
              ? RequestPageMessage.ClickedPane({ pane: value })
              : undefined,
        },
        view: (tabs) => {
          const tab = (pane: typeof Pane.Type, label: string, count?: number) =>
            TabsTab(h, tabs, {
              value: pane,
              class: cn(
                "group-data-[variant=underline]/tabs-list:h-11 data-[active]:font-semibold",
              ),
            }).children(
              label,
              count !== undefined && [
                " ",
                h.span
                  .class(cn("font-normal text-faint-foreground"))
                  .children(String(count)),
              ],
            );
          return tabs
            .root(Card(h, { class: cn("overflow-hidden") }))
            .attr("id", "received")
            .children(
              CardHeader(h, { class: cn("py-0 pr-3 pl-1") }).children(
                TabsList(h, tabs, {
                  class: cn("gap-0 data-[orientation=horizontal]:border-b-0"),
                }).children(
                  tab("body", "Body"),
                  tab(
                    "headers",
                    "Headers",
                    Object.keys(request.headers).length,
                  ),
                  TabsIndicator(h, tabs),
                ),
                h.span.class(cn("flex-1")),
                model.pane === "body" &&
                  Json.text(request.body) !== null &&
                  request.body.byteLength > 0 &&
                  CopyButton(h, {
                    key: "body",
                    props: {
                      text: Json.text(request.body) ?? "",
                      label: "Copy the body",
                    },
                  }),
              ),
              // Only the pane being read is drawn: a body can be long.
              TabsPanel(h, tabs, { value: "body" })?.children(
                model.pane === "body" && body(request),
              ),
              TabsPanel(h, tabs, { value: "headers" })?.children(
                model.pane === "headers" && headers(request),
              ),
            );
        },
      });

    const target = { signIn: !local, environmentId };
    const checking = h.isRunning(CheckRequest);

    /** Check again, for a held request: the one way out of being held. */
    const checkAgainButton = (variant: "default" | "outline") =>
      Button(h, {
        variant,
        size: "sm",
        loading: checking,
        onPress: RequestPageMessage.ClickedCheckAgain(),
      })
        .attr("aria-label", "Check this request again")
        .children(Icons.Refresh(h, 13), checking ? "Checking…" : "Check again");

    /**
     * What the last check again did, in the endpoint's own outcome, beside
     * the verdict the page showed when it was asked (`checkedFrom`), so a
     * reason it already gave is not said twice. It comes and goes, so it
     * is keyed: what follows it (the commands, each with its copy button)
     * is then never drawn anew.
     */
    const checkedAgain = () => {
      if (model.checkError !== null) {
        return Hint(h, { tone: "destructive", class: cn("mt-3") })
          .key("check-error")
          .attr("role", "alert")
          .children(model.checkError);
      }
      if (model.checked === null) {
        return null;
      }
      const said = CheckAgain.one(model.checked, model.checkedFrom);
      return Banner(h, {
        variant: said.tone === "default" ? "default" : said.tone,
        class: cn("mt-3 mb-0 items-start"),
      })
        .key("checked-again")
        .attrs({ role: "status", "data-slot": "checked-again" })
        .children(
          h.div
            .class(cn("min-w-0 flex-1"))
            .children(
              h.strong.class(cn("font-medium")).children(said.title),
              said.text !== null &&
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(said.text),
            ),
        );
    };

    /** The checks the timeline has of it, in order. */
    const recordedChecks =
      timeline === undefined ? [] : Words.verifyOf(timeline).checks;

    /**
     * The provider it is checked as, and each check the timeline has of
     * it, in order, step by step; before the timeline is read, the
     * verdict's own.
     */
    const everyCheck = (
      verification: NonNullable<RequestDetail["verification"]>,
    ) => {
      const shown = Verdict.checkedAs(verification.scheme, verification.check);
      return [
        h.h3
          .class(cn("mb-1.5 text-xs font-medium text-muted-foreground"))
          .children("Checked as"),
        ProviderName(h, shown, {
          caption: shown.caption,
          class: cn("mb-3 flex"),
        }),
        recordedChecks.length === 0
          ? CheckSteps(h, verification.check)
          : checkList(recordedChecks),
      ];
    };

    /** Checks as the timeline has them, each step by step. */
    const checkList = (checks: typeof recordedChecks) =>
      h.ol.attr("aria-label", "Every check").children(
        checks.map((check, index) => {
          const checkedAs = check.verification;
          return h.li
            .key(String(index))
            .attr("data-check", check.kind)
            .class(
              cn("mt-3 border-t pt-3 first:mt-0 first:border-t-0 first:pt-0"),
            )
            .children(
              h.h3
                .class(cn("mb-2.5 text-xs font-medium text-muted-foreground"))
                .children(
                  check.kind === "arrival"
                    ? "Checked on arrival"
                    : `Checked again${Words.byWhom(check.by, names)}`,
                  h.span
                    .class(cn("font-normal text-faint-foreground"))
                    .children(
                      ` · ${Format.moment(check.at)}`,
                      checkedAs !== null &&
                        ` · ${Verdict.schemeTitle(checkedAs.scheme)} · ${checkedAs.mode}`,
                    ),
                ),
              checkedAs === null
                ? h.p
                    .class(cn("text-muted-foreground"))
                    .children(
                      "Its source no longer verifies, so it was released unchecked.",
                    )
                : CheckSteps(h, checkedAs.check),
            );
        }),
      );

    /** The commands that do from a terminal what the card does. */
    const terminal = (source: string | null, locally: string | undefined) =>
      h.details
        .key("terminal")
        .attr("data-slot", "terminal")
        .class(cn("group mt-4 text-xs"))
        .children(
          h.summary
            .class(
              cn(
                "w-fit cursor-pointer text-muted-foreground select-none hover:text-foreground",
              ),
            )
            .children("Use the terminal instead"),
          h.p
            .class(cn("mt-2 text-muted-foreground"))
            .children("Check it again:"),
          Copyable(h, {
            key: "verify-request",
            text: SignatureCommands.verifyRequest(target, requestId),
            label: "Copy the command that checks it again",
          }),
          locally !== undefined && [
            h.p
              .class(cn("mt-3 text-muted-foreground"))
              .children(
                "Try a secret on your machine: save the body as body.json, put the secret in ",
                Code(h).children(
                  SignatureCommands.secretVariable(source ?? ""),
                ),
                ", and run the service's own check:",
              ),
            Copyable(h, {
              key: "verify-locally",
              text: locally,
              label: "Copy the command that checks it on your machine",
            }),
          ],
          h.p
            .class(cn("mt-3 text-muted-foreground"))
            .children(
              "Every command and flag: ",
              TextLink(h, { href: SignatureCommands.cliDocs }).children(
                "dh, Verifying signatures",
              ),
              ".",
            ),
        );

    /**
     * The Verify stage's detail: the verdict as a sentence, why it failed
     * and what to do, a secret to test in the page, and every check step
     * by step beside it, under the provider it was checked as.
     */
    const verifyDetail = (
      request: RequestDetail,
      verification: NonNullable<RequestDetail["verification"]>,
    ) => {
      const reason = Verdict.reasonOf(verification.check);
      const held = request.held;
      const source = request.source;
      const sourcePage =
        source === null
          ? null
          : href(AppRoute.Source({ params: { environmentId, source } }));
      const fixable = reason !== undefined && Verdict.secretCouldFix(reason);
      const locally =
        reason === undefined || source === null
          ? undefined
          : SignatureCommands.verifyLocally({
              scheme: verification.scheme,
              source,
              receivedAt: DateTime.formatIso(request.receivedAt),
              headers: request.headers,
            });
      return Card(h, { class: cn("mb-4 overflow-hidden") })
        .attr("data-slot", "verification")
        .children(
          // Its actions go under the title on a phone, rather than out of
          // the card.
          CardHeader(h, { class: cn("flex-wrap") }).children(
            CardTitle(h).children("Verify"),
            VerdictMark(h, verification),
            h.span.class(cn("flex-1")),
            reason !== undefined &&
              fixable &&
              sourcePage !== null &&
              h.a
                .class(buttonVariants({ variant: "outline", size: "sm" }))
                .attr("href", sourcePage)
                .children("Set secret"),
            held && checkAgainButton("default"),
          ),
          h.div
            .class(
              cn(
                "grid grid-cols-2 gap-x-8 gap-y-5 p-4 max-md:grid-cols-1",
                // A panel is a phone's width: the check goes under the verdict.
                inPanel && "grid-cols-1",
              ),
            )
            .children(
              h.div.class(cn("min-w-0")).children(
                h.p
                  .attr("data-slot", "verdict")
                  .class(cn("text-md font-medium text-foreground"))
                  .children(Verdict.headline(verification)),
                // The headline already says what a failure came to. What
                // comes and goes in this column is keyed, so the rest keep
                // their place (and the copy buttons what they were doing).
                (request.test || reason === undefined) &&
                  h.p
                    .key("about")
                    .class(cn("mt-1 text-muted-foreground"))
                    .children(
                      request.test
                        ? "A test event: signed by Durablehooks, as the source's scheme signs, and checked as any webhook is."
                        : verification.mode === "enforce"
                          ? "Its source enforces: a webhook that fails is held, and given no delivery."
                          : "Its source reports: a webhook that fails is delivered anyway, marked as failed.",
                    ),
                reason !== undefined &&
                  Reason(h, reason, verification.scheme, {
                    class: cn("mt-3"),
                    held,
                  }).key("reason"),
                // Only where a secret is what puts it right: a missing
                // header or a stale time fails whatever the secret.
                mayTry(request) &&
                  source !== null &&
                  h.div
                    .key("try-secret")
                    .attr("data-slot", "trial")
                    .children(
                      TrySecret(h, {
                        props: {
                          environmentId,
                          source,
                          scheme: verification.scheme,
                          request,
                          offerSet: held,
                          pushed: WatchRules.pushes(freshness),
                        },
                        onEmit: {
                          Saved: () => RequestPageMessage.SavedTrySecret(),
                        },
                      }),
                    ),
                checkedAgain(),
                held &&
                  h.p
                    .key("passes")
                    .class(cn("mt-4 text-xs text-muted-foreground"))
                    .children(
                      "One that passes is delivered now. Its provider was answered 401, so it may also send it again by itself, and then both arrive.",
                    ),
                held && terminal(source, locally),
              ),
              h.div.class(cn("min-w-0")).children(everyCheck(verification)),
            ),
        );
    };

    /**
     * Verify, for a request with no verdict now. One checked before (held,
     * then released because its source no longer verifies) lists those
     * checks; one never checked says why, and how to set it up.
     */
    const notVerified = (request: RequestDetail) => {
      if (recordedChecks.length > 0 && timeline !== undefined) {
        return Card(h, { class: cn("mb-4 overflow-hidden") })
          .attr("data-slot", "checks")
          .children(
            CardHeader(h).children(
              CardTitle(h).children("Verify"),
              h.span
                .class(cn("text-xs text-muted-foreground"))
                .children(Words.verifyLine(Words.verifyOf(timeline))),
            ),
            h.div
              .class(cn("p-4"))
              .children(checkedAgain(), checkList(recordedChecks)),
          );
      }
      const source = request.source;
      const said = Words.notVerified(source);
      const [before = "", rest = ""] = said.text.split("{}");
      return Card(h, { class: cn("mb-4 overflow-hidden") })
        .attr("data-slot", "not-verified-detail")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Verify"),
            h.span
              .class(cn("text-xs text-muted-foreground"))
              .children("Not verified"),
          ),
          h.div.class(cn("p-4")).children(
            // What checking again did stays when the verdict goes: a
            // request released because its source no longer verifies has
            // none.
            checkedAgain(),
            h.p.children(
              said.code === null
                ? said.text
                : [before, Code(h).children(said.code), rest],
              ". Anybody who knows its address can send it a webhook.",
            ),
            source !== null &&
              h.a
                .class(
                  buttonVariants({
                    variant: "outline",
                    size: "sm",
                    class: cn("mt-3"),
                  }),
                )
                .attr(
                  "href",
                  href(AppRoute.Source({ params: { environmentId, source } })),
                )
                .children("Set up verification"),
          ),
        );
    };

    /**
     * Where a destination sent it when it was routed there: as recorded,
     * or, where it has moved since and nothing recorded the first, the
     * address it is sent to now, said as that.
     */
    const routedTo = (address: Words.RoutedTo) =>
      h.span.class(cn("flex min-w-0 items-baseline gap-1.5")).children(
        address.now &&
          h.span
            .class(cn("shrink-0 text-xs text-muted-foreground"))
            .children("now sent to"),
        Code(h, { class: cn("truncate text-muted-foreground") })
          .attr("title", address.url)
          .children(address.url),
      );

    /** The Route stage's detail: where routing sent it, or why nowhere. */
    const routeDetail = (request: RequestDetail, shown: TimelineData) => {
      const route = Words.routeOf(shown);
      const source = request.source;
      const seeConnections = h.a
        .class(buttonVariants({ variant: "outline", size: "sm" }))
        .attr("href", connections)
        .children("See connections");
      return Card(h, { class: cn("mb-4 overflow-hidden") })
        .attr("data-slot", "route")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Route"),
            h.span
              .class(cn("text-xs text-muted-foreground"))
              .children(Words.routeLine(route, source)),
          ),
          route.state === "done"
            ? h.ul.class(cn("divide-y")).children(
                route.destinations.map((destination) => {
                  const lane = shown.lanes.find(
                    (each) => each.deliveryId === destination.deliveryId,
                  );
                  return h.li
                    .key(destination.deliveryId)
                    .class(
                      cn("flex flex-wrap items-baseline gap-x-3 px-4 py-2.5"),
                    )
                    .children(
                      h.span
                        .class(cn("font-medium"))
                        .children(destination.destination),
                      lane !== undefined && routedTo(Words.routedTo(lane)),
                      h.span.class(cn("flex-1")),
                      h.span
                        .class(cn("text-xs text-muted-foreground"))
                        .children(
                          destination.by === "arrival"
                            ? `as it arrived, ${Format.clock(destination.at)}`
                            : destination.by === "check"
                              ? `once it passed a check, ${Format.moment(destination.at)}`
                              : `added by a replay, ${Format.moment(destination.at)}`,
                        ),
                    );
                }),
              )
            : h.div
                .class(cn("p-4"))
                .children(
                  h.p.children(
                    route.state === "waiting"
                      ? "It is held, so routing has not sent it anywhere. It is routed once it passes a check, to where routing sends its source then."
                      : source === null
                        ? "The path names no source, so no connection could match it: it was stored and delivered nowhere."
                        : [
                            "No connection sends ",
                            Code(h).children(source),
                            " anywhere, so this webhook was stored and delivered nowhere.",
                          ],
                  ),
                  route.state === "idle" &&
                    h.p
                      .class(cn("mt-1 text-muted-foreground"))
                      .children(
                        source === null
                          ? "A replay would match no source either. Send a new webhook to a path that names a connected source."
                          : "Connect it to a destination and replay this request: it is delivered as if it had just arrived.",
                      ),
                  route.state === "idle" &&
                    h.div.class(cn("mt-3")).children(seeConnections),
                ),
        );
    };

    /** An attempt's detail, with Replay for its delivery. */
    const attemptDetail = (shown: TimelineData, found: Words.Found) => {
      const { lane, attempt } = found;
      const replaying = h.isRunning(ReplayDelivery, {
        deliveryId: lane.deliveryId,
      });
      const failure =
        model.deliveryError?.deliveryId === lane.deliveryId
          ? model.deliveryError.message
          : null;
      // Only the axis draws a run as one bar: the panel, which has no
      // axis, lists each attempt, so it says nothing of a run.
      const run = inPanel
        ? undefined
        : layout(shown)
            .lanes.find((each) => each.lane.deliveryId === lane.deliveryId)
            ?.drawn.find(
              (step) =>
                step._tag === "Run" &&
                step.attempts.some(
                  (one) => one.attemptId === attempt.attemptId,
                ),
            );
      return [
        AttemptCard(h, {
          found,
          detail: h.queries.attempt,
          showHeaders: RequestPageMessage.ClickedPane({ pane: "headers" }),
          narrow: inPanel,
          actions: Button(h, {
            variant: "outline",
            size: "sm",
            loading: replaying,
            onPress: RequestPageMessage.ClickedReplayDelivery({
              deliveryId: lane.deliveryId,
            }),
          })
            .attr("aria-label", `Replay the delivery to ${lane.destination}`)
            .children(Icons.Replay(h), "Replay"),
          run:
            run?._tag === "Run"
              ? h.div
                  .attr("data-slot", "run")
                  .class(
                    cn(
                      "flex flex-wrap items-center gap-1.5 border-b bg-muted px-4 py-2 text-xs text-muted-foreground",
                    ),
                  )
                  .children(
                    `Drawn as one bar: ${run.attempts.length} attempts that failed alike.`,
                    run.attempts.map((one) =>
                      Button(h, {
                        variant: "ghost",
                        size: "sm",
                        onPress: RequestPageMessage.ChoseAttempt({
                          attemptId: one.attemptId,
                        }),
                      })
                        .key(one.attemptId)
                        .attr(
                          "aria-pressed",
                          one.attemptId === attempt.attemptId
                            ? "true"
                            : "false",
                        )
                        .children(`Attempt ${one.number}`),
                    ),
                  )
              : undefined,
        }).key(`attempt-${attempt.attemptId}`),
        failure !== null &&
          Hint(h, { tone: "destructive", class: cn("-mt-2 mb-4") })
            .key("replay-failure")
            .attr("role", "alert")
            .children(failure),
      ];
    };

    /** What is chosen on the timeline, below it. */
    const chosenDetail = (request: RequestDetail) => {
      if (timeline === undefined) {
        // Before the timeline is read, the verdict is still the request's.
        return request.verification !== null
          ? verifyDetail(request, request.verification)
          : null;
      }
      const choice = Words.choiceOf(timeline, picked);
      if (choice._tag === "Attempt") {
        const found = Words.findAttempt(timeline, choice.attemptId);
        return found === undefined ? null : attemptDetail(timeline, found);
      }
      if (choice.step === "route") {
        return routeDetail(request, timeline);
      }
      return request.verification !== null
        ? verifyDetail(request, request.verification)
        : notVerified(request);
    };

    /** In the place of the lanes, when there are none: why. */
    const nothingDelivered = (request: RequestDetail) => {
      const deliveriesNote = Verdict.deliveriesNote(request.verification);
      return request.held && deliveriesNote !== null
        ? State(h, {
            title: deliveriesNote.title,
            text: deliveriesNote.text,
            action: checkAgainButton("outline"),
          }).attr("data-slot", "held")
        : State(h, {
            title: "Sent nowhere",
            text:
              request.source === null
                ? "The path names no source, so no connection could match it."
                : `No connection sent "${request.source}" anywhere when this arrived.`,
            action: h.a
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .attr("href", connections)
              .children("See connections"),
          });
    };

    /** The request, once read, as the page or the panel lays it out. */
    const loaded = (request: RequestDetail) => {
      const path =
        request.query === ""
          ? request.path
          : `${request.path}?${request.query}`;
      const deliveriesNote = Verdict.deliveriesNote(request.verification);
      const replayingRequest = h.isRunning(ReplayRequest);
      const sourcePage =
        request.source === null
          ? null
          : href(
              AppRoute.Source({
                params: { environmentId, source: request.source },
              }),
            );

      const curl = CopyButton(h, {
        key: "curl",
        props: {
          text: Curl.command(`${ingest}${path}`, request),
          label: "Copy this request as a curl command",
          caption: "Copy as cURL",
        },
      });
      // A held request is checked again, never replayed: a replay would
      // deliver round the check, and the API refuses it.
      const replay =
        !request.held &&
        Button(h, {
          loading: replayingRequest,
          onPress: RequestPageMessage.ClickedReplayRequest(),
        })
          .attr("aria-label", "Replay this request")
          .children(
            Icons.Replay(h),
            replayingRequest ? "Replaying…" : "Replay",
          );
      // A new test event from its source, with what was typed: never on a
      // request whose path names no source.
      const editAndSend =
        request.source !== null &&
        EditAndSend(h, {
          key: "edit-and-send",
          props: {
            environmentId,
            request,
            source: request.source,
            pushed: WatchRules.pushes(freshness),
            replayable: !request.held,
          },
          onEmit: {
            Sent: ({ requestId: sent }) =>
              RequestPageMessage.SentEdited({ requestId: sent }),
            ReplayInstead: () => RequestPageMessage.ClickedReplayRequest(),
          },
        });

      // Titled with what it says it is about, when it says (`invoice.paid`),
      // its method and path then said beneath; else with them.
      const { eventType } = request;
      const titled =
        eventType === null
          ? [Method(h, { class: cn("text-sm") }).children(request.method), path]
          : eventType;
      // The page's head, with its facts; the panel's, in a line.
      const head = inPanel
        ? [
            h.div
              .key("header")
              .class(cn("mb-4"))
              .children(
                h.div.class(cn("flex min-w-0 items-center gap-2.5")).children(
                  h.h2
                    .class(cn("truncate text-lg font-semibold tracking-tight"))
                    .attr("title", eventType ?? path)
                    .children(titled),
                  request.source !== null && Badge(h).children(request.source),
                  request.test && TestMark(h),
                ),
                h.p
                  .attr("data-slot", "facts")
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(
                    [
                      eventType === null
                        ? undefined
                        : `${request.method} ${path}`,
                      Format.moment(request.receivedAt),
                      Format.bytes(request.body.byteLength),
                      request.headers["content-type"],
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · "),
                  ),
                h.div
                  .class(cn("mt-3 flex flex-wrap items-center gap-2"))
                  .children(replay, curl, editAndSend),
              ),
          ]
        : [
            PageHeader(h, {
              title: titled,
              description:
                eventType === null ? undefined : `${request.method} ${path}`,
              beside: [
                request.source !== null && Badge(h).children(request.source),
                request.test && TestMark(h),
              ],
              actions: [curl, replay, editAndSend],
            }).key("header"),
          ];

      return [
        ...head,
        // Keyed, as they come and go: what follows them is then never drawn
        // anew.
        model.replayError !== null &&
          Hint(h, { tone: "destructive", class: cn("-mt-2 mb-3") })
            .key("replay-error")
            .attr("role", "alert")
            .children(model.replayError),
        model.replayedNowhere &&
          Banner(h)
            .key("replayed-nowhere")
            .attrs({ role: "status", "data-slot": "replayed-nowhere" })
            .children(
              request.source === null
                ? "Nothing replayed: the path names no source, so routing sends this request nowhere."
                : `Nothing replayed: routing sends "${request.source}" nowhere. Connect it to a destination, then replay it again.`,
            ),
        !inPanel &&
          Facts(h)
            .key("facts")
            .children(
              Fact(h, {
                label: "Received",
                value: Format.moment(request.receivedAt),
              }),
              Fact(h, {
                label: "Size",
                value: [
                  Format.bytes(request.body.byteLength),
                  request.headers["content-type"],
                ]
                  .filter((part) => part !== undefined)
                  .join(" · "),
              }),
              Fact(h, { label: "Source", value: request.source ?? "None" }),
            ),
        // Delivered anyway, under report: said above what it led to.
        deliveriesNote !== null &&
          !request.held &&
          h.p
            .key("deliveries-note")
            .attr("data-slot", "deliveries-note")
            .class(
              cn(
                "mb-4 flex items-start gap-2 rounded-lg border bg-warning/10 px-4 py-2.5 text-xs",
              ),
            )
            .children(
              Dot(h, { tone: "warning", class: cn("mt-1") }),
              h.span.children(
                h.strong
                  .class(cn("font-medium"))
                  .children(deliveriesNote.title),
                ". ",
                h.span
                  .class(cn("text-muted-foreground"))
                  .children(deliveriesNote.text),
              ),
            ),
        ...AsyncResult.match(h.queries.timeline, {
          onInitial: () => [
            Card(h, { class: cn("mb-4") })
              .key("timeline")
              .children(Loading(h)),
          ],
          onFailure: (failed) => [
            Card(h, { class: cn("mb-4") })
              .key("timeline")
              .children(Problem(h, failureOf(failed))),
          ],
          onSuccess: ({ value: shown }) => {
            const options = {
              timeline: shown,
              now,
              chosen: Words.choiceOf(shown, picked),
              names,
              choose,
              sourcePage,
              connections,
              replay: (lane: { readonly deliveryId: DeliveryId }) =>
                RequestPageMessage.ClickedReplayDelivery({
                  deliveryId: lane.deliveryId,
                }),
              replaying: (lane: { readonly deliveryId: DeliveryId }) =>
                h.isRunning(ReplayDelivery, {
                  deliveryId: lane.deliveryId,
                }),
              // The panel is a phone's width at any window's.
              narrow: inPanel,
            };
            // A lane with no attempt replays from its own row, so why that
            // failed is said under the timeline.
            const laneFailure = shown.lanes.find(
              (lane) =>
                lane.attempts === 0 &&
                model.deliveryError?.deliveryId === lane.deliveryId,
            );
            return [
              Pipeline(h, options).key("pipeline"),
              TimelineCard(h, {
                ...options,
                empty: nothingDelivered(request),
                beside: Freshness(h, freshness),
              }).key("timeline"),
              laneFailure !== undefined &&
                model.deliveryError !== null &&
                Hint(h, { tone: "destructive", class: cn("-mt-2 mb-4") })
                  .key("lane-replay-failure")
                  .attr("role", "alert")
                  .children(model.deliveryError.message),
            ];
          },
        }),
        h.div.key("detail").children(chosenDetail(request)),
        h.div.key("received").children(received(request)),
      ];
    };

    const content = AsyncResult.match(h.queries.request, {
      onInitial: () => Loading(h),
      onFailure: (failed) => Problem(h, failureOf(failed)),
      onSuccess: ({ value: request }) => loaded(request),
    });

    if (inPanel) {
      return h.div.children(
        SplitPanelBar(h).children(
          Code(h, { class: cn("min-w-0 truncate text-muted-foreground") })
            .attr("title", requestId)
            .children(requestId),
          CopyButton(h, {
            key: "id",
            props: { text: requestId, label: "Copy the identifier" },
          }),
          h.span.class(cn("flex-1")),
          // Its own page opens on what is chosen here.
          h.a
            .class(buttonVariants({ variant: "ghost", size: "icon-sm" }))
            .attrs({
              href: href(
                AppRoute.Request({ params: route.params, search: picked }),
              ),
              "aria-label": "Open on its own page",
              title: "Open on its own page",
            })
            .children(Icons.ExternalLink(h)),
          Button(h, {
            variant: "ghost",
            size: "icon-sm",
            onPress: RequestPageMessage.ClickedClose(),
          })
            .attrs({ "aria-label": "Close", title: "Close (Esc)" })
            .children(Icons.X(h, 16)),
        ),
        SplitPanelBody(h).children(content),
      );
    }

    return Page(h, { width: "full" }).children(
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: requests }).children("Requests"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(Code(h).children(requestId)),
        CopyButton(h, {
          key: "id",
          props: { text: requestId, label: "Copy the identifier" },
        }),
      ),
      content,
    );
  },
});

export const RequestPage = RequestPageNoDeps.pipe(
  Component.provide([
    GetRequest.layer,
    GetTimeline.layer,
    GetAttempt.layer,
    ListMembers.layer,
    ReplayRequest.layer,
    ReplayDelivery.layer,
    CheckRequest.layer,
  ]),
);
