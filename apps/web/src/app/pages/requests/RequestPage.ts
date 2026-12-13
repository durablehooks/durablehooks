/**
 * One request: what was received, exactly as it arrived, and its timeline
 * (docs/timeline.md). Its head says what it is once: the title, its source
 * and whether it is a test as badges beside it, and a line of facts (its
 * method and path, its size, when it arrived). Then the timeline's card, a
 * row per stage, each its name and its state in a word, and a lane per
 * delivery on one time axis, where a stage's row or an attempt's bar is
 * chosen; below it what is chosen there, a stage's detail or an
 * attempt's, which says why; and the body and headers as they came.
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
 * (docs/signatures.md, "The dashboard"): the verdict's mark in its head,
 * then rows (checked as, mode, the secret that matched or the reason,
 * with the provider's hint and what to do behind an ⓘ), and every check
 * step by step, a line each. Each fact is said once: the timeline says a
 * stage's state in a word or two, the card why. A held request was given
 * no delivery: its Deliver row says it was skipped, where its lanes would
 * be; it is checked again (**Check again**, in the card's head and
 * nowhere else, the single-request endpoint), never replayed, which the
 * API refuses: a replay never goes round the check. What checking again
 * did is said in the endpoint's own four outcomes, until the page is
 * left. A test event carries the Test mark in the head. Where a secret is
 * what puts a failure right, the Verify stage's detail also tests one on
 * the request in the page (`TrySecret`).
 *
 * It is drawn in two places (`layout`): on the request's own page, and in
 * the panel beside the Requests and Deliveries lists (`#ui/split`), which
 * shows the same parts, with the same queries, Commands and rules, laid
 * out for its width: a bar with the identifier, its own page and a close,
 * a compact head with the same facts, then the same timeline (drawn as on
 * a phone, with no axis), what is chosen on it, and the
 * body and headers. Which request a list has open is the list's (its
 * address), and the panel only says it was asked to close (`Closed`).
 * What is chosen on its timeline is the panel's own (`picked`), since the
 * list's address names only the request; its own page opens on it. Beside
 * Deliveries a row is one delivery, and the panel opens on its last
 * attempt (`delivery`), never on another destination's failure, or on
 * Route, where it is named, while it has none.
 *
 * Replay delivery, on a failed delivery's attempt, is the filled button;
 * Replay request never is, since it also sends again to every destination
 * already delivered. For the same reason Replay request asks first, in a
 * dialog that names the environment and every recipient as the
 * environment reads them when it opens (`PlanReplay`, `ReplayPlan.ts`):
 * each destination, how it is reached (its origin, or `dh listen`), and
 * what the replay does there (runs a handler that succeeded again, tries
 * a failure again, brings a retry forward, or delivers for the first
 * time). Its button says whom it replays to, and a replay to nowhere, or
 * one the environment would refuse, offers no button at all. What it
 * showed is sent back to confirm (`expect`): if routing or a delivery
 * changed meanwhile (`dh connect` added a destination, a URL changed
 * under the same name, another tab replayed one), nothing is sent, the
 * question goes, and why is said (`replayStale`) until Replay request is
 * pressed again; it never sends again on its own. Cancel has focus first.
 * It is sent once: a confirm with no question open, for another request,
 * with no plan read, or while one is on its way sends nothing, and Back
 * to the page never asks it again. A request its source now enforces
 * verification for, and that was never verified, is offered neither
 * replay (`GetReplayPlan`): the environment refuses it.
 *
 * Replay delivery sends at once only what is there to retry: a delivery
 * whose handler already succeeded (`Words.alreadyDelivered`, whichever of
 * its attempts is shown) asks first, as Replay request does, naming the
 * environment and the destination (`replayDeliveryAsked`). Either way it
 * sends the delivery's status and attempts as shown, and the environment
 * refuses it, sending nothing, if another tab or `dh` has moved it on
 * since (a replay, a retry, a settle); the refusal is said under it. A delivery
 * being replayed is not sent again until its replay is answered
 * (`replayingDeliveries`), nor until the timeline read shows that replay
 * and its attempt (`replayedUnread`): the failure still shown after the
 * answer, or the lane pending with the replay's attempt due, is not what
 * the delivery may now be, and a press on it would send it again,
 * unasked, where it may be delivered. One pending, which a replay may
 * store nothing for, waits instead for an attempt more. Once sent,
 * the page follows that delivery
 * (`followed`): its latest attempt stays the one shown, where focus is,
 * even when another delivery's failure would now be the first thing
 * wrong, until something else is chosen.
 */
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import type { Timeline as TimelineData } from "@durablehooks/api/Timeline";
import type { Lane } from "@durablehooks/delivery/domain/RequestTimeline";
import {
  type RequestDetail,
  RequestVerification,
} from "@durablehooks/api/Verdicts";
import {
  DeliveryExpectation,
  DeliveryReplayExpectation,
  DeliveryReplayPlan,
  expectationOf,
  ReplayPlan,
  RequestExpectation,
} from "@durablehooks/delivery/application/ReplayConditions";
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
  type View,
} from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { AlertDialog, Tabs } from "@effect/ui-kit";
import { DateTime, Effect, Layer, Schema, Stream } from "effect";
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
import { Key, KeyValues, Value } from "#ui/list";
import { Page, PageHeader } from "#ui/page";
import { SplitPanelBar, SplitPanelBody } from "#ui/split";
import { Loading, Note } from "#ui/state";
import { TabsIndicator, TabsList, TabsPanel, TabsTab } from "#ui/tabs";
import { BadgeTip, InfoTip } from "#ui/tooltip";
import { AttemptCard } from "../../components/AttemptDetail.ts";
import { Copyable } from "../../components/Copyable.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Freshness, Problem } from "../../components/Parts.ts";
import { ProviderName } from "../../components/Provider.ts";
import { layout, TimelineCard } from "../../components/Timeline.ts";
import {
  CheckSteps,
  Reason,
  TestMark,
  VerdictMark,
} from "../../components/Verification.ts";
import * as CheckAgain from "../../domain/CheckAgain.ts";
import * as Curl from "../../domain/Curl.ts";
import * as Json from "../../domain/Json.ts";
import * as ReplayWords from "../../domain/ReplayPlan.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as TimelinePrompt from "../../domain/TimelinePrompt.ts";
import * as Words from "../../domain/Timeline.ts";
import * as Verdict from "../../domain/Verdict.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetAttempt } from "../../queries/GetAttempt.ts";
import { GetReplayPlan } from "../../queries/GetReplayPlan.ts";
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
  /** Replay request was pressed: where it would go is read, and asked. */
  ClickedReplayRequest: {},
  /** Where a replay of `requestId` would go now, as the environment says. */
  SucceededPlanReplay: { requestId: RequestId, plan: ReplayPlan },
  FailedPlanReplay: { requestId: RequestId, message: Schema.String },
  DismissedReplayRequest: {},
  ConfirmedReplayRequest: {},
  /** How many deliveries the replay reached: none when routing sent it nowhere. */
  SucceededReplayRequest: { replayed: Schema.Int },
  /** Refused, nothing sent: what was confirmed changed meanwhile. */
  StaleReplayRequest: { message: Schema.String },
  FailedReplayRequest: { message: Schema.String },
  /** Replay delivery was pressed: asked first if it was delivered. */
  ClickedReplayDelivery: { deliveryId: DeliveryId },
  /** Where a replay of the delivery asked about would go now. */
  SucceededPlanDeliveryReplay: {
    deliveryId: DeliveryId,
    plan: DeliveryReplayPlan,
  },
  FailedPlanDeliveryReplay: { deliveryId: DeliveryId, message: Schema.String },
  DismissedReplayDelivery: {},
  ConfirmedReplayDelivery: {},
  SucceededReplayDelivery: { deliveryId: DeliveryId },
  /**
   * Sent at once from its last attempt, it was refused, nothing sent: its
   * destination points elsewhere now. Where it would go is read, and
   * asked, as `shown`.
   */
  AddressChangedReplayDelivery: {
    deliveryId: DeliveryId,
    shown: DeliveryExpectation,
  },
  FailedReplayDelivery: { deliveryId: DeliveryId, message: Schema.String },
  /** The timeline was read: a replay it now shows is no longer held. */
  ReadTimeline: {},
  /** Cancel delivery was pressed: asked first. */
  ClickedCancelDelivery: { deliveryId: DeliveryId },
  DismissedCancelDelivery: {},
  ConfirmedCancelDelivery: {},
  FailedCancelDelivery: { deliveryId: DeliveryId, message: Schema.String },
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
 * Reads where a replay of the request would go now, fresh, for the
 * question: never the page's cached read, so what is shown is what the
 * environment has as the question opens.
 */
export class PlanReplay extends Command.Service<PlanReplay>()(
  "requests/PlanReplay",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    mode: "switch",
    success: RequestPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, requestId }) =>
        api.requests
          .replayPlan({ params: { environmentId, requestId }, query: {} })
          .pipe(
            // A missed routing update can leave the page offering a replay
            // even after the dialog learned verification now blocks it.
            Effect.tap((plan) =>
              plan.refusal === "unverified"
                ? GetReplayPlan.invalidate({ environmentId, requestId })
                : Effect.void,
            ),
            Effect.match({
              onSuccess: (plan) =>
                RequestPageMessage.SucceededPlanReplay({ requestId, plan }),
              onFailure: (error) =>
                RequestPageMessage.FailedPlanReplay({
                  requestId,
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Reads where a replay of one delivery would go now, fresh, for its
 * question: who sends it, its origin, whether that is another address
 * than its last attempt went to, and whether it would be refused.
 */
export class PlanDeliveryReplay extends Command.Service<PlanDeliveryReplay>()(
  "deliveries/PlanDeliveryReplay",
  {
    args: {
      environmentId: EnvironmentId,
      requestId: RequestId,
      deliveryId: DeliveryId,
      shown: DeliveryExpectation,
    },
    mode: "switch",
    success: RequestPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, requestId, deliveryId, shown }) =>
        api.deliveries
          .replayPlan({ params: { environmentId, deliveryId } })
          .pipe(
            Effect.tap((plan) =>
              plan.refusal === "unverified"
                ? refreshReplay(environmentId, requestId)
                : ReplayWords.sameAsShown(plan, shown)
                  ? Effect.void
                  : GetTimeline.invalidate({ environmentId, requestId }),
            ),
            Effect.match({
              onSuccess: (plan) =>
                RequestPageMessage.SucceededPlanDeliveryReplay({
                  deliveryId,
                  plan,
                }),
              onFailure: (error) =>
                RequestPageMessage.FailedPlanDeliveryReplay({
                  deliveryId,
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

// A refusal publishes no change. Refresh the stale view even while
// live, without repeating the write.
const refreshReplay = Effect.fn("RequestPage.refreshReplay")(
  (environmentId: EnvironmentId, requestId: RequestId) =>
    Effect.all(
      [
        GetTimeline.invalidate({ environmentId, requestId }),
        GetReplayPlan.invalidate({ environmentId, requestId }),
      ],
      { discard: true },
    ),
);

/**
 * Replays the request to exactly what the question showed (`expect`):
 * each delivery it has there attempted again, and one it has none for
 * made. Refused, with nothing sent, if routing or a delivery changed.
 */
export class ReplayRequest extends Command.Service<ReplayRequest>()(
  "requests/ReplayRequest",
  {
    args: { ...onRequest, expect: RequestExpectation },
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
      return ({ environmentId, requestId, expect, pushed }) =>
        api.requests
          .replay({ params: { environmentId, requestId }, payload: { expect } })
          .pipe(
            Effect.tapError((error) =>
              pushed && error._tag === "ReplayStale"
                ? refreshReplay(environmentId, requestId)
                : Effect.void,
            ),
            Effect.match({
              onSuccess: (replayed) =>
                RequestPageMessage.SucceededReplayRequest({
                  replayed: replayed.length,
                }),
              onFailure: (error) =>
                error._tag === "ReplayStale"
                  ? RequestPageMessage.StaleReplayRequest({
                      message: Failure.from(error).message,
                    })
                  : RequestPageMessage.FailedReplayRequest({
                      message: Failure.from(error).message,
                    }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Replays one delivery: another attempt at it, whatever its status, but
 * only if it is still as shown (`expect`): with the routing version its
 * recipient was shown under, or, sent at once from its last attempt, only
 * to the address that attempt went to. Refused for that, nothing is sent
 * and its question is asked instead (`AddressChangedReplayDelivery`).
 * Runs of different deliveries are apart, so each card's button says
 * only whether its own is running.
 */
export class ReplayDelivery extends Command.Service<ReplayDelivery>()(
  "deliveries/ReplayDelivery",
  {
    args: {
      ...onRequest,
      deliveryId: DeliveryId,
      expect: DeliveryReplayExpectation,
    },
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
      return ({ environmentId, requestId, deliveryId, expect, pushed }) =>
        api.deliveries
          .replay({
            params: { environmentId, deliveryId },
            payload: { expect },
          })
          .pipe(
            Effect.tapError((error) =>
              pushed && error._tag === "ReplayStale"
                ? refreshReplay(environmentId, requestId)
                : Effect.void,
            ),
            Effect.match({
              // What it now is, the timeline's read again shows.
              onSuccess: () =>
                RequestPageMessage.SucceededReplayDelivery({ deliveryId }),
              onFailure: (error) =>
                error._tag === "ReplayStale" && error.reason === "address"
                  ? RequestPageMessage.AddressChangedReplayDelivery({
                      deliveryId,
                      shown: {
                        status: expect.status,
                        attemptCount: expect.attemptCount,
                      },
                    })
                  : RequestPageMessage.FailedReplayDelivery({
                      deliveryId,
                      message: Failure.from(error).message,
                    }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Cancels one pending delivery that nobody is sending: it is never
 * attempted again unless it is replayed. One being sent, or settled
 * since, is refused, and the refusal is said under it.
 */
export class CancelDelivery extends Command.Service<CancelDelivery>()(
  "deliveries/CancelDelivery",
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
        api.deliveries.cancel({ params: { environmentId, deliveryId } }).pipe(
          Effect.match({
            // What it now is, the timeline's read again shows.
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              RequestPageMessage.FailedCancelDelivery({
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

/** The countdown's clock, or the page's, whichever is later. */
const nowOf = (
  props: { readonly now: DateTime.Utc },
  model: { readonly clock: DateTime.Utc | null },
): DateTime.Utc =>
  model.clock !== null && DateTime.isGreaterThan(model.clock, props.now)
    ? model.clock
    : props.now;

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
 * the panel's own beside a list; with nothing chosen, the delivery last
 * replayed here (`followed`), else, in the panel, the one it was opened
 * from, if any (`delivery`, a row of Deliveries).
 */
const pickedOf = (
  props: {
    readonly layout: RequestLayout;
    readonly route: { readonly search: typeof Picked.Type };
    readonly delivery?: DeliveryId | undefined;
  },
  model: {
    readonly picked: typeof Picked.Type;
    readonly followed: DeliveryId | null;
  },
): typeof Picked.Type & { readonly delivery?: DeliveryId | undefined } =>
  props.layout === "page"
    ? { ...props.route.search, delivery: model.followed ?? undefined }
    : { ...model.picked, delivery: model.followed ?? props.delivery };

/**
 * The detail below the timeline, where focus goes when a delivery with no
 * attempt is replayed from its lane: the lane's button goes once the
 * delivery is pending again, and the detail is where its outcome comes.
 */
const DetailRef = Html.ref("RequestDetail", "div");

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

/**
 * Whether the environment could refuse to replay a request as never
 * verified: it has a source, is not held, and was not verified. Whether
 * its source enforces verification now is the environment's to say.
 */
const mayBeRefused = (request: RequestDetail): boolean =>
  request.source !== null &&
  !request.held &&
  request.verification?.status !== "verified";

/** Whether a timeline has a delivery counting down to its next attempt. */
const countsDown = (timeline: TimelineData): boolean =>
  timeline.lanes.some((lane) => Words.nextOf(lane) !== undefined);

/**
 * What sending a delivery's replay changes: the page follows it (nothing
 * else chosen, the address's choice dropped on its own page), it is on
 * its way, and the last failure said is gone. Focus moves to the detail
 * when it was replayed from its lane, with no attempt (`DetailRef`).
 */
const replaySent = (
  props: {
    readonly layout: RequestLayout;
    readonly route: { readonly search: typeof Picked.Type };
  },
  model: {
    readonly replayingDeliveries: ReadonlyArray<DeliveryId>;
    readonly replayedUnread: ReadonlyArray<Unread>;
  },
  lane: Lane,
  now: DateTime.Utc,
) => ({
  fields: {
    deliveryError: null,
    followed: lane.deliveryId,
    picked: {},
    replayingDeliveries: [...model.replayingDeliveries, lane.deliveryId],
    replayedUnread: [
      ...model.replayedUnread.filter(
        (each) => each.deliveryId !== lane.deliveryId,
      ),
      {
        deliveryId: lane.deliveryId,
        after: lastReplayed(lane),
        ...(lane.status === "pending"
          ? { pending: { attempts: lane.attempts, due: dueAt(lane, now) } }
          : {}),
      },
    ],
  },
  clearAddress:
    props.layout === "page" &&
    (props.route.search.attempt !== undefined ||
      props.route.search.step !== undefined),
  focusDetail: lane.attempts === 0,
});

/**
 * A delivery replayed here whose outcome the timeline read does not show
 * yet (`stillUnread`).
 */
const Unread = Schema.Struct({
  deliveryId: DeliveryId,
  /** The lane's last replay when it was sent, if it had one. */
  after: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * Its lane when it was sent, if pending: how many attempts it had, and
   * whether its next attempt was due (`dueAt`), so its replay may store
   * nothing (it is owed, or being sent already) and no replay is to come.
   */
  pending: Schema.optionalKey(
    Schema.Struct({ attempts: Schema.Int, due: Schema.Boolean }),
  ),
});
type Unread = typeof Unread.Type;

/**
 * Whether a pending lane's next attempt is due at `now`, so a replay
 * finds it owed (or being sent) and stores nothing. One counting down to
 * a retry, sent by the dispatcher (`Next`) or waiting for a machine from
 * then (`Waited`), is reopened by a replay, which the timeline comes to
 * show. A pause says nothing of when, and holds every attempt back, so a
 * paused one counts as due.
 */
const dueAt = (lane: Lane, now: DateTime.Utc): boolean => {
  const last = lane.steps.at(-1);
  const from =
    last?._tag === "Next"
      ? last.at
      : last?._tag === "Waited" && last.to === null && last.reason === "machine"
        ? last.from
        : undefined;
  return from === undefined || !DateTime.isGreaterThan(from, now);
};

/** Whether a pending lane waits on a machine or a pause, not its attempt. */
const waitsElsewhere = (lane: Lane): boolean => {
  const last = lane.steps.at(-1);
  return (
    lane.status === "pending" && last?._tag === "Waited" && last.to === null
  );
};

/** Where a lane was last replayed: the step's place and when. */
const lastReplay = (
  lane: Lane,
): { readonly index: number; readonly at: DateTime.Utc } | undefined =>
  lane.steps.reduce<
    { readonly index: number; readonly at: DateTime.Utc } | undefined
  >(
    (last, step, index) =>
      step._tag === "Replayed" ? { index, at: step.at } : last,
    undefined,
  );

/** When a lane was last replayed, if it ever was. */
const lastReplayed = (lane: Lane): DateTime.Utc | null =>
  lastReplay(lane)?.at ?? null;

/**
 * The replays a timeline read leaves unread. One is read once its lane
 * has a replay later than `after`, and has moved on from it: an attempt
 * since, settled, or waiting for something other than its attempt (a
 * machine, a pause). Replayed with its attempt still due, the lane says
 * pending as it would just before that attempt delivers it, and a press
 * then could send it again, unasked. One whose lane the read no longer
 * has is let go, as there is nothing of it to press.
 *
 * One pending when sent is read too once its lane has an attempt more
 * than it had, or is settled: its replay may never show, as one owed or
 * being sent stores nothing. Until then the lane still says the retry it
 * was replayed from, whose attempt may have delivered it already. One
 * that was due, and so stored nothing, is read as well once it waits on a
 * machine or a pause, which may be for as long as an hour.
 */
const stillUnread = (
  timeline: TimelineData,
  unread: ReadonlyArray<Unread>,
): ReadonlyArray<Unread> =>
  unread.filter((each) => {
    const lane = timeline.lanes.find(
      (one) => one.deliveryId === each.deliveryId,
    );
    if (lane === undefined) return false;
    if (
      each.pending !== undefined &&
      (lane.status !== "pending" ||
        lane.attempts > each.pending.attempts ||
        (each.pending.due && waitsElsewhere(lane)))
    ) {
      return false;
    }
    const replay = lastReplay(lane);
    if (
      replay === undefined ||
      (each.after !== null && !DateTime.isGreaterThan(replay.at, each.after))
    ) {
      return true;
    }
    const since = lane.steps.slice(replay.index + 1);
    return (
      lane.status === "pending" &&
      since.at(-1)?._tag === "Next" &&
      !since.some((step) => step._tag === "Attempt")
    );
  });

/**
 * Whether a delivery's replay is not to be sent again: one is on its way,
 * or was answered and the timeline does not show it yet.
 */
const holding = (
  model: {
    readonly replayingDeliveries: ReadonlyArray<DeliveryId>;
    readonly replayedUnread: ReadonlyArray<Unread>;
  },
  deliveryId: DeliveryId,
): boolean =>
  model.replayingDeliveries.includes(deliveryId) ||
  model.replayedUnread.some((each) => each.deliveryId === deliveryId);

/**
 * Replays a delivery. While nothing is pushed, its answer waits for the
 * timeline it invalidated to be read again, so the two land together;
 * while Live, it invalidates nothing, and `replayedUnread` waits instead.
 */
const replayDelivery = (
  args: ReturnType<typeof onThis>,
  deliveryId: DeliveryId,
  expect: DeliveryReplayExpectation,
) =>
  ReplayDelivery.make({ ...args, deliveryId, expect }).pipe(
    Command.afterRefetch(WatchRules.readWithin),
  );

/**
 * A delivery as its lane shows it: what a replay of it sends back, so the
 * environment refuses it if it has moved on since. Its attempts as the
 * environment counts them, not as many as are drawn: a machine's delivery
 * the sweep gave up has one counted and none drawn.
 */
const shownAs = (lane: Lane): DeliveryExpectation => ({
  status: lane.status,
  attemptCount: Words.attemptCountOf(lane),
});

/**
 * Asking about replaying one delivery of the request shown, as `shown`:
 * the question, open at once, and the read of where it would go.
 */
const askDelivery = (
  props: {
    readonly route: {
      readonly params: {
        readonly environmentId: EnvironmentId;
        readonly requestId: RequestId;
      };
    };
  },
  deliveryId: DeliveryId,
  shown: DeliveryExpectation,
) => ({
  fields: {
    replayDeliveryAsked: {
      requestId: props.route.params.requestId,
      deliveryId,
      expect: shown,
      plan: null,
      planError: null,
    },
  },
  read: PlanDeliveryReplay.make({
    ...props.route.params,
    shown,
    deliveryId,
  }),
});

/** The timeline, once it has been read. */
const timelineOf = (
  result: AsyncResult.AsyncResult<TimelineData, Failure.Failure>,
): TimelineData | undefined =>
  AsyncResult.isSuccess(result) ? result.value : undefined;

/** A delivery's lane on the timeline read, if it is one of this request's. */
const laneOf = (
  result: AsyncResult.AsyncResult<TimelineData, Failure.Failure>,
  deliveryId: DeliveryId | undefined,
): Lane | undefined =>
  timelineOf(result)?.lanes.find((lane) => lane.deliveryId === deliveryId);

export const RequestPageNoDeps = Html.component({
  name: "RequestPage",
  props: Schema.Struct({
    route: RequestRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /**
     * The environment's name, which Replay request names in its question:
     * the replay goes to this environment's routing as it is now.
     */
    environment: Schema.String,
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
    /**
     * In the panel beside Deliveries, the row's delivery: the timeline
     * opens on its last attempt, not on another destination's.
     */
    delivery: Schema.optional(DeliveryId),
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
    /**
     * The request Replay request asks about, while it asks: a confirm
     * replays only this one, never another the page shows by then.
     */
    replayAsked: Schema.NullOr(RequestId),
    /**
     * Where a replay of the request asked about would go, as read when
     * the question opened: what it shows, and what a confirm sends back.
     * `null` until it is read.
     */
    replayPlan: Schema.NullOr(ReplayPlan),
    /** Why where it would go could not be read, while the question is open. */
    replayPlanError: Schema.NullOr(Schema.String),
    /**
     * Why the last confirmed replay sent nothing: what it showed changed.
     * Said until Replay request is pressed again.
     */
    replayStale: Schema.NullOr(Schema.String),
    /**
     * A replay of the request is on its way: until it is answered,
     * pressing Replay request again asks nothing and sends nothing.
     */
    replayingRequest: Schema.Boolean,
    /** Why replaying the request failed, until it is replayed again. */
    replayError: Schema.NullOr(Schema.String),
    /** The last replay of the request reached no destination. */
    replayedNowhere: Schema.Boolean,
    /**
     * The delivery Replay delivery asks about, while it asks: one already
     * delivered, or one sent at once whose destination turned out to
     * point elsewhere. A confirm replays only this one, of this request,
     * once where it goes is read and shown.
     */
    replayDeliveryAsked: Schema.NullOr(
      Schema.Struct({
        requestId: RequestId,
        deliveryId: DeliveryId,
        /** The delivery as it was shown when asked: what a confirm sends. */
        expect: DeliveryExpectation,
        /**
         * Where it would go, read when asked: shown, and its routing
         * version is what a confirm sends. `null` until read.
         */
        plan: Schema.NullOr(DeliveryReplayPlan),
        planError: Schema.NullOr(Schema.String),
      }),
    ),
    /**
     * Deliveries whose replay is on its way: until it is answered, Replay
     * delivery on one asks nothing and sends nothing.
     */
    replayingDeliveries: Schema.Array(DeliveryId),
    /**
     * Deliveries replayed here whose replay, and its attempt, the
     * timeline read does not show yet (`stillUnread`): Replay delivery on
     * one asks nothing and sends nothing until it does, as what is still
     * shown is not what it now is.
     */
    replayedUnread: Schema.Array(Unread),
    /**
     * The delivery last replayed here, whose latest attempt is shown while
     * nothing else is chosen (`pickedOf`): its outcome stays in view, and
     * focus with it, when another delivery's failure becomes the first
     * thing wrong.
     */
    followed: Schema.NullOr(DeliveryId),
    /** The delivery Cancel delivery asks about, while it asks. */
    cancelling: Schema.NullOr(DeliveryId),
    /** Why replaying or cancelling one delivery failed, and which. */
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
  // No run outlives the page, so none is on its way once it is restored.
  // Nor is a question open: Back to the page must not ask it again.
  restore: (model) => ({
    ...model,
    clock: null,
    replayingRequest: false,
    replayAsked: null,
    replayPlan: null,
    replayPlanError: null,
    replayDeliveryAsked: null,
    replayingDeliveries: [],
    replayedUnread: [],
    cancelling: null,
  }),
  queries: {
    request: { query: GetRequest, args: ({ props }) => props.route.params },
    timeline: {
      query: GetTimeline,
      args: ({ props }) => props.route.params,
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? RequestPageMessage.ReadTimeline()
          : undefined,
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
    // Only whether replaying is offered at all, and only where it may not
    // be: a request with a source that was never verified, and is not
    // held (held is refused anyway). One verified is always offered. The
    // question reads its own.
    replayPlan: {
      query: GetReplayPlan,
      args: ({ props, queries }) =>
        AsyncResult.isSuccess(queries.request) &&
        mayBeRefused(queries.request.value)
          ? props.route.params
          : undefined,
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
    replayAsked: null,
    replayPlan: null,
    replayPlanError: null,
    replayStale: null,
    replayingRequest: false,
    replayError: null,
    replayedNowhere: false,
    replayDeliveryAsked: null,
    replayingDeliveries: [],
    replayedUnread: [],
    followed: null,
    cancelling: null,
    deliveryError: null,
    clock: null,
    picked: {},
  }),
  update: {
    ClickedClose: ($) => $.emit(RequestPageEvents.Closed()),
    ClickedPane: ($, { pane }) => $.evolve({ pane }),
    // Asked afresh each time: what was said of a stale replay goes, and
    // where it would go now is read for the question.
    ClickedReplayRequest: ($) =>
      $.model.replayingRequest || $.model.replayAsked !== null
        ? $
        : $.evolve({
            replayAsked: $.props.route.params.requestId,
            replayPlan: null,
            replayPlanError: null,
            replayStale: null,
            replayError: null,
            replayedNowhere: false,
            // One refusal at a time: a delivery's goes with a new press.
            deliveryError: null,
          }).run(
            PlanReplay.make({
              environmentId: $.props.route.params.environmentId,
              requestId: $.props.route.params.requestId,
            }),
          ),
    // Only for the question still open about that request.
    SucceededPlanReplay: ($, { requestId, plan }) =>
      $.model.replayAsked === requestId
        ? $.evolve({ replayPlan: plan, replayPlanError: null })
        : $,
    FailedPlanReplay: ($, { requestId, message }) =>
      $.model.replayAsked === requestId
        ? $.evolve({ replayPlanError: message })
        : $,
    DismissedReplayRequest: ($) =>
      $.evolve({ replayAsked: null, replayPlan: null, replayPlanError: null }),
    // Only what was shown is confirmed, once: no question open, another
    // request's, no plan read, one that goes nowhere or is refused, or a
    // replay already on its way sends nothing.
    ConfirmedReplayRequest: ($) => {
      const plan = $.model.replayPlan;
      const closed = {
        replayAsked: null,
        replayPlan: null,
        replayPlanError: null,
      };
      return $.model.replayAsked !== $.props.route.params.requestId ||
        $.model.replayingRequest ||
        plan === null ||
        !ReplayWords.confirmable(plan)
        ? $.evolve(closed)
        : $.evolve({
            ...closed,
            replayingRequest: true,
            replayError: null,
            replayStale: null,
            replayedNowhere: false,
          }).run(
            ReplayRequest.make({
              ...onThis($.props),
              expect: expectationOf(plan),
            }),
          );
    },
    SucceededReplayRequest: ($, { replayed }) =>
      $.evolve({ replayingRequest: false, replayedNowhere: replayed === 0 }),
    // Nothing was sent: said until the person asks again, never retried.
    StaleReplayRequest: ($, { message }) =>
      $.evolve({ replayingRequest: false, replayStale: message }),
    FailedReplayRequest: ($, { message }) =>
      $.evolve({ replayingRequest: false, replayError: message }),
    // A delivery already delivered asks first, once where it would go is
    // read; one to retry is sent at once, only to the address its last
    // attempt went to. Neither is sent while its last replay is on its
    // way, while another is asked about, nor when it is not on this
    // request's timeline. What any earlier press refused goes: one
    // refusal is said at a time.
    ClickedReplayDelivery: ($, { deliveryId }) => {
      const lane = laneOf($.queries.timeline, deliveryId);
      if (
        lane === undefined ||
        holding($.model, deliveryId) ||
        $.model.replayDeliveryAsked !== null
      ) {
        return $;
      }
      const quiet = {
        deliveryError: null,
        replayStale: null,
        replayError: null,
      };
      if (Words.alreadyDelivered(lane)) {
        const ask = askDelivery($.props, deliveryId, shownAs(lane));
        return $.evolve({ ...quiet, ...ask.fields }).run(ask.read);
      }
      const sent = replaySent($.props, $.model, lane, nowOf($.props, $.model));
      const step = $.evolve({ ...quiet, ...sent.fields }).run(
        replayDelivery(onThis($.props), deliveryId, shownAs(lane)),
      );
      const focus = HtmlCommand.Focus.make({ ref: DetailRef }).pipe(
        Command.asNoop,
      );
      const unchoose = Router.patchSearch(
        AppRoute,
        $.props.route,
        { step: undefined, attempt: undefined },
        { history: "replace" },
      ).pipe(Command.asNoop);
      return sent.clearAddress
        ? sent.focusDetail
          ? step.run(unchoose, focus)
          : step.run(unchoose)
        : sent.focusDetail
          ? step.run(focus)
          : step;
    },
    // Only for the question still open about that delivery, and only
    // while it is as shown: changed since, nothing is asked, and why is
    // said under it. Never asked again with what is there now.
    SucceededPlanDeliveryReplay: ($, { deliveryId, plan }) => {
      const asked = $.model.replayDeliveryAsked;
      if (asked === null || asked.deliveryId !== deliveryId) return $;
      return ReplayWords.sameAsShown(plan, asked.expect)
        ? $.evolve({
            replayDeliveryAsked: { ...asked, plan, planError: null },
          })
        : $.evolve({
            replayDeliveryAsked: null,
            deliveryError: {
              deliveryId,
              message: ReplayWords.changedSinceWords,
            },
          });
    },
    FailedPlanDeliveryReplay: ($, { deliveryId, message }) => {
      const asked = $.model.replayDeliveryAsked;
      return asked === null || asked.deliveryId !== deliveryId
        ? $
        : $.evolve({ replayDeliveryAsked: { ...asked, planError: message } });
    },
    DismissedReplayDelivery: ($) => $.evolve({ replayDeliveryAsked: null }),
    // Only what was shown, once: no question open, another request's, no
    // plan read, one refused, or a replay already on its way sends
    // nothing. It sends the routing version the recipient was read
    // under: changed since, the environment refuses it.
    ConfirmedReplayDelivery: ($) => {
      const asked = $.model.replayDeliveryAsked;
      const lane =
        asked === null || asked.requestId !== $.props.route.params.requestId
          ? undefined
          : laneOf($.queries.timeline, asked.deliveryId);
      if (
        asked === null ||
        asked.plan === null ||
        asked.plan.refusal !== null ||
        lane === undefined ||
        holding($.model, lane.deliveryId)
      ) {
        return $.evolve({ replayDeliveryAsked: null });
      }
      // As it was when asked, not as it is now: had it moved on while the
      // question was open, the environment refuses it.
      const sent = replaySent($.props, $.model, lane, nowOf($.props, $.model));
      const step = $.evolve({ ...sent.fields, replayDeliveryAsked: null }).run(
        replayDelivery(onThis($.props), lane.deliveryId, {
          ...asked.expect,
          routingVersion: asked.plan.routingVersion,
        }),
      );
      return sent.clearAddress
        ? step.run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { step: undefined, attempt: undefined },
              { history: "replace" },
            ).pipe(Command.asNoop),
          )
        : step;
    },
    // Answered, it is held still until the timeline shows it: the read
    // that does may land before the answer, as it was waited for or
    // pushed, or after it.
    SucceededReplayDelivery: ($, { deliveryId }) => {
      const timeline = timelineOf($.queries.timeline);
      return $.evolve({
        replayingDeliveries: $.model.replayingDeliveries.filter(
          (each) => each !== deliveryId,
        ),
        replayedUnread:
          timeline === undefined
            ? $.model.replayedUnread
            : stillUnread(timeline, $.model.replayedUnread),
      });
    },
    // Refused because its destination points elsewhere now: nothing was
    // replayed, so nothing is waited for, and where it would go is read
    // and asked, as it was shown when pressed. Not for a delivery no
    // longer on this request's timeline, nor while another is asked.
    AddressChangedReplayDelivery: ($, { deliveryId, shown }) => {
      const released = {
        replayingDeliveries: $.model.replayingDeliveries.filter(
          (each) => each !== deliveryId,
        ),
        replayedUnread: $.model.replayedUnread.filter(
          (each) => each.deliveryId !== deliveryId,
        ),
      };
      if (
        laneOf($.queries.timeline, deliveryId) === undefined ||
        $.model.replayDeliveryAsked !== null
      ) {
        return $.evolve(released);
      }
      const ask = askDelivery($.props, deliveryId, shown);
      return $.evolve({ ...released, ...ask.fields }).run(ask.read);
    },
    // Refused, nothing was replayed, so there is nothing to wait for.
    FailedReplayDelivery: ($, { deliveryId, message }) =>
      $.evolve({
        replayingDeliveries: $.model.replayingDeliveries.filter(
          (each) => each !== deliveryId,
        ),
        replayedUnread: $.model.replayedUnread.filter(
          (each) => each.deliveryId !== deliveryId,
        ),
        deliveryError: { deliveryId, message },
      }),
    ReadTimeline: ($) => {
      const timeline = timelineOf($.queries.timeline);
      if (timeline === undefined || $.model.replayedUnread.length === 0) {
        return $.model;
      }
      const unread = stillUnread(timeline, $.model.replayedUnread);
      return unread.length === $.model.replayedUnread.length
        ? $.model
        : $.evolve({ replayedUnread: unread });
    },
    ClickedCancelDelivery: ($, { deliveryId }) =>
      $.evolve({ cancelling: deliveryId }),
    DismissedCancelDelivery: ($) => $.evolve({ cancelling: null }),
    ConfirmedCancelDelivery: ($) =>
      $.model.cancelling === null
        ? $
        : $.evolve({ cancelling: null, deliveryError: null }).run(
            CancelDelivery.make({
              ...onThis($.props),
              deliveryId: $.model.cancelling,
            }),
          ),
    FailedCancelDelivery: ($, { deliveryId, message }) =>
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
        ? $.evolve({ picked: { step }, followed: null })
        : $.evolve({ followed: null }).run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { step, attempt: undefined },
              { history: "replace" },
            ).pipe(Command.asNoop),
          ),
    ChoseAttempt: ($, { attemptId }) =>
      $.props.layout === "panel"
        ? $.evolve({ picked: { attempt: attemptId }, followed: null })
        : $.evolve({ followed: null }).run(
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
    const now = nowOf(h.props, model);
    const timeline = timelineOf(h.queries.timeline);
    // Its own page's address, to open on what is shown here: what was
    // chosen, else what the delivery it follows shows (the row it was
    // opened from, or the one replayed here).
    const fromRow =
      picked.step === undefined &&
      picked.attempt === undefined &&
      picked.delivery !== undefined &&
      timeline !== undefined
        ? Words.choiceOf(timeline, picked)
        : undefined;
    const shownSearch =
      fromRow?._tag === "Attempt"
        ? { attempt: fromRow.attemptId }
        : fromRow?._tag === "Step"
          ? { step: fromRow.step }
          : { step: picked.step, attempt: picked.attempt };
    /** Whether a delivery's replay is on its way. */
    const replayingOne = (deliveryId: DeliveryId) =>
      holding(model, deliveryId) || h.isRunning(ReplayDelivery, { deliveryId });
    // Neither replay is offered for a request the environment would refuse
    // as never verified, now that its source enforces verification. Until
    // that is read, they are offered as before, and refused if pressed.
    const readPlan = h.queries.replayPlan;
    const unverified =
      AsyncResult.isSuccess(readPlan) && readPlan.value.refusal === "unverified"
        ? readPlan.value
        : undefined;
    const replayOffered = unverified === undefined;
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
          return Note(h, {
            class: cn("flex items-center justify-center gap-1"),
          })
            .key("binary")
            .children(
              `${Format.bytes(shown.size)}, not text`,
              InfoTip(h, {
                key: "binary-tip",
                props: {
                  text: `dh requests get ${request.id} --json prints it as base64`,
                  label: "Read it from the CLI",
                },
              }),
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

    /**
     * Check again, for a held request: the one way out of being held, in
     * the Verify card's head and nowhere else. Why a pass may arrive twice
     * is the ⓘ beside it.
     */
    const checkAgainButton = () => [
      InfoTip(h, {
        key: "check-again-tip",
        props: {
          text: "Delivers it if it passes. The sender got a 401 and may also send it again",
          label: "About checking again",
        },
      }),
      Button(h, {
        size: "sm",
        loading: checking,
        onPress: RequestPageMessage.ClickedCheckAgain(),
      })
        .attr("aria-label", "Check this request again")
        .children(Icons.Refresh(h, 13), checking ? "Checking…" : "Check again"),
    ];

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
     * Each check the timeline has of it, in order, step by step; before
     * the timeline is read, the verdict's own.
     */
    const everyCheck = (
      verification: NonNullable<RequestDetail["verification"]>,
    ) =>
      recordedChecks.length === 0
        ? CheckSteps(h, verification.check)
        : checkList(recordedChecks, verification);

    /** One fact of the Verify card: its name, then its value. */
    const row = <C extends View.Input<typeof RequestPageMessage.Type, unknown>>(
      label: string,
      value: C,
    ) =>
      h.div
        .key(label)
        .class(cn("flex min-w-0 gap-3.5 py-1"))
        .children(
          h.dt.class(cn("w-24 shrink-0 text-muted-foreground")).children(label),
          h.dd.class(cn("min-w-0 flex-1")).children(value),
        );

    /** Checks as the timeline has them, each step by step. */
    const checkList = (
      checks: typeof recordedChecks,
      current: { readonly scheme: string; readonly mode: string } | null,
    ) =>
      h.ol.attr("aria-label", "Every check").children(
        checks.map((check, index) => {
          const checkedAs = check.verification;
          // What it was checked as is said once, in the rows beside: a
          // check made as something else says what.
          const asOther =
            checkedAs !== null &&
            (current === null ||
              checkedAs.scheme !== current.scheme ||
              checkedAs.mode !== current.mode);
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
                      asOther &&
                        checkedAs !== null &&
                        ` · ${Verdict.schemeTitle(checkedAs.scheme)} · ${checkedAs.mode}`,
                    ),
                ),
              checkedAs === null
                ? h.p
                    .class(cn("text-muted-foreground"))
                    .children(
                      "Released unchecked: its source no longer verifies",
                    )
                : CheckSteps(h, checkedAs.check),
            );
        }),
      );

    /**
     * The commands that do from a terminal what the card does: check it
     * again, and try a secret on this machine with the webhook's own
     * headers (the command names the file and the variable it reads).
     */
    const terminal = (locally: string | undefined) =>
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
            .children("CLI"),
          Copyable(h, {
            key: "verify-request",
            text: SignatureCommands.verifyRequest(target, requestId),
            label: "Copy the command that checks it again",
          }),
          locally !== undefined &&
            Copyable(h, {
              key: "verify-locally",
              text: locally,
              label: "Copy the command that checks it on your machine",
            }),
          h.p.class(cn("mt-2")).children(
            TextLink(h, {
              href: SignatureCommands.cliDocs,
              class: cn("text-muted-foreground"),
            }).children("CLI docs"),
          ),
        );

    /**
     * The Verify stage's detail: its mark and Check again in the head; the
     * provider it was checked as, the mode, the secret that matched or why
     * it failed (what to do behind the ⓘ), as rows; a secret to test in
     * the page, and the commands; and every check step by step beside it.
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
      const shown = Verdict.checkedAs(verification.scheme, verification.check);
      const matched = Verdict.matchedSecret(verification.check);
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
            held && checkAgainButton(),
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
                // What comes and goes in this column is keyed, so the rest
                // keep their place (and the copy buttons what they were
                // doing).
                h.dl
                  .key("facts")
                  .attr("data-slot", "verdict")
                  .class(cn("flex flex-col"))
                  .children(
                    row(
                      "Checked as",
                      ProviderName(h, shown, { caption: shown.caption }),
                    ),
                    row(
                      "Mode",
                      verification.mode === "report"
                        ? BadgeTip(h, {
                            key: "mode",
                            props: {
                              text: "Report mode",
                              tip: Verdict.modeTips.report,
                              variant: "warning",
                            },
                          })
                        : h.span
                            .class(cn("inline-flex items-center gap-1"))
                            .children(
                              "Enforce",
                              InfoTip(h, {
                                key: "mode",
                                props: {
                                  text: Verdict.modeTips.enforce,
                                  label: "About enforce",
                                },
                              }),
                            ),
                    ),
                    matched !== undefined && row("Secret", matched),
                    reason !== undefined &&
                      row("Reason", [
                        Reason(h, reason, verification.scheme, { held }),
                        TextLink(h, {
                          href: SignatureCommands.reasonDocs,
                          class: cn("text-xs text-muted-foreground"),
                        }).children("Docs"),
                      ]),
                  ),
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
                held && terminal(locally),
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
                .children(Words.verifyWord(Words.verifyOf(timeline))),
            ),
            h.div
              .class(cn("p-4"))
              .children(checkedAgain(), checkList(recordedChecks, null)),
          );
      }
      const source = request.source;
      const said = Words.notVerified(source);
      const [before = "", rest = ""] = said.text.split("{}");
      return Card(h, { class: cn("mb-4 overflow-hidden") })
        .attr("data-slot", "not-verified-detail")
        .children(
          CardHeader(h).children(CardTitle(h).children("Verify")),
          h.div.class(cn("p-4")).children(
            // What checking again did stays when the verdict goes: a
            // request released because its source no longer verifies has
            // none.
            checkedAgain(),
            h.p.children(
              said.code === null
                ? said.text
                : [before, Code(h).children(said.code), rest],
            ),
            source !== null &&
              h.div.class(cn("mt-3 flex items-center gap-1.5")).children(
                h.a
                  .class(buttonVariants({ variant: "outline", size: "sm" }))
                  .attr(
                    "href",
                    href(
                      AppRoute.Source({ params: { environmentId, source } }),
                    ),
                  )
                  .children("Set up verification"),
                InfoTip(h, {
                  key: "unverified-tip",
                  props: {
                    text: "Anybody who knows its address can send it a webhook",
                    label: "Why verify",
                  },
                }),
              ),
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
                      // One attempted is cancelled from its attempt.
                      lane !== undefined &&
                        lane.attempts === 0 &&
                        cancelButton(lane),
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
            : // The head says what came of it; here, what puts it right.
              h.div.class(cn("p-4")).children(
                h.p.class(cn("text-muted-foreground")).children(
                  route.state === "waiting"
                    ? "Routed once it passes a check."
                    : source === null
                      ? "Send it to a path that names a connected source."
                      : // Never a replay the environment would refuse.
                        !replayOffered
                        ? "Not replayed: send a test event instead."
                        : [
                            "Connect ",
                            Code(h).children(source),
                            ", then replay this request.",
                          ],
                ),
                route.state === "idle" &&
                  h.div.class(cn("mt-3")).children(seeConnections),
              ),
        );
    };

    /**
     * Cancel delivery, for a delivery still pending; nothing for one that
     * has settled, which only Replay sends again.
     */
    const cancelButton = (lane: Lane) =>
      lane.status === "pending" &&
      Button(h, {
        variant: "destructive-outline",
        size: "sm",
        loading: h.isRunning(CancelDelivery, { deliveryId: lane.deliveryId }),
        onPress: RequestPageMessage.ClickedCancelDelivery({
          deliveryId: lane.deliveryId,
        }),
      })
        .key("cancel-delivery")
        .attrs({
          "aria-label": `Cancel the delivery to ${lane.destination}`,
          "data-slot": "cancel-delivery",
        })
        .children("Cancel delivery");

    /** An attempt's detail, with Replay for its delivery. */
    const attemptDetail = (shown: TimelineData, found: Words.Found) => {
      const { lane, attempt } = found;
      const replaying = replayingOne(lane.deliveryId);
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
        // Keyed by its delivery, not the attempt: a replay's new attempt
        // becomes the one chosen, and a card drawn anew would take the
        // focused Replay delivery with it, focus falling to the page and a
        // list beside it no longer answering J, K and Esc.
        AttemptCard(h, {
          found,
          detail: h.queries.attempt,
          showHeaders: RequestPageMessage.ClickedPane({ pane: "headers" }),
          narrow: inPanel,
          actions: [
            cancelButton(lane),
            replayOffered &&
              Button(h, {
                // A failed delivery's replay is what to do here, so it is the
                // one filled button: Replay request also sends again to
                // every destination that was delivered.
                variant: lane.status === "failed" ? "default" : "outline",
                size: "sm",
                loading: replaying,
                onPress: RequestPageMessage.ClickedReplayDelivery({
                  deliveryId: lane.deliveryId,
                }),
              })
                // One delivery, to one destination: said apart from Replay
                // request, which sends every one again, in its words and its
                // name, each holding the words shown.
                .key("replay-delivery")
                .attr("aria-label", `Replay delivery to ${lane.destination}`)
                .children(Icons.Replay(h), "Replay delivery"),
          ],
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
                    `${run.attempts.length} attempts in this bar`,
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
        }).key(`attempt-${lane.deliveryId}`),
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

    /** The request, once read, as the page or the panel lays it out. */
    const loaded = (request: RequestDetail) => {
      const path =
        request.query === ""
          ? request.path
          : `${request.path}?${request.query}`;
      const replayingRequest =
        model.replayingRequest || h.isRunning(ReplayRequest);

      const curl = CopyButton(h, {
        key: "curl",
        props: {
          text: Curl.command(`${ingest}${path}`, request),
          label: "Copy this request as a curl command",
          caption: "Copy as cURL",
        },
      });
      // A held request is checked again, never replayed: a replay would
      // deliver round the check, and the API refuses it. Nor is one its
      // source now enforces verification for, never verified.
      const replay =
        !request.held &&
        replayOffered &&
        Button(h, {
          // Never the filled button: it sends again to every destination,
          // those already delivered too, so it asks first. One delivery's
          // replay is in its attempt's detail.
          variant: "outline",
          loading: replayingRequest,
          onPress: RequestPageMessage.ClickedReplayRequest(),
        })
          .attr("aria-label", "Replay request to all its destinations")
          .children(
            Icons.Replay(h),
            replayingRequest ? "Replaying…" : "Replay request",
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
            replayable: !request.held && replayOffered,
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
      // What it is, said once, under the title: its method and path when
      // the title is its event type, its size, and when it arrived. Its
      // source and whether it is a test are the badges beside the title.
      const facts = [
        eventType === null ? undefined : `${request.method} ${path}`,
        Format.bytes(request.body.byteLength),
        Format.moment(request.receivedAt),
      ]
        .filter((part) => part !== undefined)
        .join(" · ");
      // The page's head; the panel's, laid out for its width.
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
                  .children(facts),
                h.div
                  .class(cn("mt-3 flex flex-wrap items-center gap-2"))
                  .children(replay, curl, editAndSend),
              ),
          ]
        : [
            PageHeader(h, {
              title: titled,
              meta: facts,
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
        // Nothing was sent; the person looks again and asks again.
        model.replayStale !== null &&
          Banner(h)
            .key("replay-stale")
            .attrs({ role: "alert", "data-slot": "replay-stale" })
            .children(model.replayStale),
        unverified !== undefined &&
          !request.held &&
          Banner(h)
            .key("not-replayable")
            .attr("data-slot", "not-replayable")
            .children(ReplayWords.refusalWords(unverified, request.source)),
        model.replayedNowhere &&
          Banner(h)
            .key("replayed-nowhere")
            .attrs({ role: "status", "data-slot": "replayed-nowhere" })
            .children(
              request.source === null
                ? "Nothing replayed: no source in the path."
                : `Nothing replayed: no connection for ${request.source}.`,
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
              replay: replayOffered
                ? (lane: { readonly deliveryId: DeliveryId }) =>
                    RequestPageMessage.ClickedReplayDelivery({
                      deliveryId: lane.deliveryId,
                    })
                : undefined,
              replaying: (lane: { readonly deliveryId: DeliveryId }) =>
                replayingOne(lane.deliveryId),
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
              TimelineCard(h, {
                ...options,
                beside: h.div
                  .class(cn("flex flex-wrap items-center gap-2"))
                  .children(
                    Freshness(h, freshness),
                    CopyButton(h, {
                      key: "agent",
                      props: {
                        label: "Copy for agent",
                        caption: "Copy for agent",
                        // Only typed IDs, enums and counts: see TimelinePrompt.
                        text: TimelinePrompt.build({ timeline: shown, target }),
                      },
                    }),
                  ),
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
        // Where focus goes when a lane with no attempt is replayed: only
        // ever by script, so it is not a stop on Tab.
        h.div
          .key("detail")
          .ref(DetailRef)
          .attrs({ tabindex: "-1", "data-slot": "chosen" })
          .class(cn("outline-none"))
          .children(chosenDetail(request)),
        h.div.key("received").children(received(request)),
        cancelDialog,
        replayDialog(request),
        replayDeliveryDialog,
      ];
    };

    // The question is asked of the delivery in the Model. Once it is
    // answered there is none to name, so the dialog goes at once.
    const cancellingTo =
      model.cancelling === null
        ? undefined
        : timeline?.lanes.find((lane) => lane.deliveryId === model.cancelling)
            ?.destination;
    const cancelDialog = AlertDialog(h, {
      key: "cancel-delivery",
      props: { open: model.cancelling !== null },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => RequestPageMessage.DismissedCancelDelivery(),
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
                    cancellingTo === undefined
                      ? "Cancel delivery?"
                      : `Cancel the delivery to ${cancellingTo}?`,
                  ),
                  AlertDialogDescription(h, alertDialog).children(
                    "It is not attempted again unless you replay it.",
                  ),
                ),
                AlertDialogFooter(h).children(
                  // Focus starts on the answer that changes nothing.
                  alertDialog
                    .initialFocus(
                      alertDialog.close(
                        h.button.class(buttonVariants({ variant: "outline" })),
                      ),
                    )
                    .children("Keep it"),
                  Button(h, {
                    variant: "destructive",
                    onPress: RequestPageMessage.ConfirmedCancelDelivery(),
                  }).children("Cancel delivery"),
                ),
              ),
            ),
          ),
        ),
    });

    // One recipient of a replay, as its question shows it: its name, how
    // it is reached (an origin, or dh listen, never a path or query), what
    // the replay does there, and, when its destination kept its name and
    // was given another URL since its last attempt, that another handler
    // gets it. One order for every row, however wide.
    const recipientRow = (row: {
      readonly destination: string;
      readonly reach: string;
      readonly impact: ReplayWords.Impact;
      readonly impactWords: string;
      readonly duplicates: boolean;
      readonly addressChanged: boolean;
    }) =>
      h.li
        .key(row.destination)
        .attrs({
          "data-destination": row.destination,
          "data-impact": row.impact,
          ...(row.addressChanged && { "data-address-changed": "true" }),
        })
        .class(cn("flex flex-col gap-0.5 px-3 py-2"))
        .children(
          h.span
            .class(cn("min-w-0"))
            .children(
              Code(h).class(cn("wrap-anywhere")).children(row.destination),
              h.span
                .class(cn("block truncate text-xs text-muted-foreground"))
                .attr("title", row.reach)
                .children(row.reach),
            ),
          h.span
            .class(
              cn(
                "text-xs",
                row.duplicates
                  ? "font-medium text-warning"
                  : "text-muted-foreground",
              ),
            )
            .children(row.impactWords),
          row.addressChanged &&
            h.span
              .attr("data-slot", "address-changed")
              .class(cn("text-xs font-medium text-warning"))
              .children(ReplayWords.changedWords),
        );

    // Asked of one delivery of the request shown: one already delivered,
    // or one sent at once whose destination turned out to point elsewhere.
    // Once another request is shown, or the delivery is not on its
    // timeline, the question goes. It names the environment and the
    // recipient as the environment read it when the question opened, and
    // says when the handler that succeeded runs again, or another handler
    // gets it. Until that is read it says so, with only Cancel; one the
    // environment would refuse is said so, with only Close.
    const asked =
      model.replayDeliveryAsked === null ||
      model.replayDeliveryAsked.requestId !== requestId
        ? undefined
        : model.replayDeliveryAsked;
    const askedLane =
      asked === undefined
        ? undefined
        : timeline?.lanes.find((lane) => lane.deliveryId === asked.deliveryId);
    const askedPlan = asked?.plan ?? null;
    const askedRefusal =
      askedPlan === null
        ? undefined
        : ReplayWords.deliveryRefusalWords(askedPlan);
    const askedConfirmable = askedPlan !== null && askedRefusal === undefined;
    const askedDescription =
      asked === undefined || asked.planError !== null
        ? undefined
        : askedPlan === null
          ? "Reading where it goes now…"
          : askedRefusal !== undefined
            ? askedRefusal
            : askedPlan.delivery.status === "delivered"
              ? "It was already delivered. Its handler, which succeeded, runs again."
              : askedPlan.addressChanged
                ? `${askedPlan.destination} points to a different address than its last attempt.`
                : "Sent now to this destination only:";
    const replayDeliveryDialog = AlertDialog(h, {
      key: "replay-delivery",
      props: { open: askedLane !== undefined },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => RequestPageMessage.DismissedReplayDelivery(),
        Settled: () => undefined,
      },
      view: (alertDialog) =>
        h.div.children(
          alertDialog.portal(h.div)?.children(
            AlertDialogBackdrop(h, alertDialog, {
              class: cn("data-[ending-style]:transition-none"),
            }),
            AlertDialogViewport(h, alertDialog, {
              class: cn("grid-rows-1"),
            }).children(
              AlertDialogPopup(h, alertDialog, {
                size: "sm",
                class: cn(
                  "overflow-y-auto overscroll-contain data-[ending-style]:transition-none",
                ),
              }).children(
                h.div
                  .class(
                    cn("min-h-0 space-y-4 overflow-y-auto overscroll-contain"),
                  )
                  .attr("tabindex", "0")
                  .children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        askedLane === undefined
                          ? "Replay delivery?"
                          : `Replay the delivery to ${askedLane.destination} in ${h.props.environment}?`,
                      ),
                      askedDescription !== undefined &&
                        AlertDialogDescription(h, alertDialog).children(
                          askedDescription,
                        ),
                      asked?.planError != null &&
                        Hint(h, { tone: "destructive" })
                          .attr("role", "alert")
                          .children(asked.planError),
                    ),
                    askedPlan !== null &&
                      askedConfirmable &&
                      h.ul
                        .attr("data-slot", "replay-recipients")
                        .class(cn("divide-y rounded-md border text-sm"))
                        .children(
                          recipientRow({
                            destination: askedPlan.destination,
                            reach: ReplayWords.reachOf(askedPlan),
                            impact: ReplayWords.impactOf(askedPlan),
                            impactWords: ReplayWords.impactWords(askedPlan),
                            duplicates: ReplayWords.duplicates(askedPlan),
                            addressChanged: askedPlan.addressChanged,
                          }),
                        ),
                  ),
                AlertDialogFooter(h, { class: cn("shrink-0") }).children(
                  // Focus starts on the answer that changes nothing.
                  alertDialog
                    .initialFocus(
                      alertDialog.close(
                        h.button.class(buttonVariants({ variant: "outline" })),
                      ),
                    )
                    .children(
                      askedConfirmable || askedPlan === null
                        ? "Cancel"
                        : "Close",
                    ),
                  askedPlan !== null &&
                    askedConfirmable &&
                    Button(h, {
                      onPress: RequestPageMessage.ConfirmedReplayDelivery(),
                    }).children(`Replay to ${askedPlan.destination}`),
                ),
              ),
            ),
          ),
        ),
    });

    // Asked of the request shown: once another is, the question goes. It
    // names the environment and each recipient as the environment read
    // them when it opened, with what the replay does there; its button
    // says whom it replays to. Until that is read it says so, with only
    // Cancel; and a replay that goes nowhere, or that the environment
    // would refuse, is said so, with only Close: never a button that
    // replays to nobody.
    const replayDialog = (request: RequestDetail) => {
      const plan = model.replayPlan;
      const confirmable = plan !== null && ReplayWords.confirmable(plan);
      const refusal =
        plan === null
          ? undefined
          : ReplayWords.refusalWords(plan, request.source);
      const description =
        model.replayPlanError !== null
          ? undefined
          : plan === null
            ? "Reading where it goes now…"
            : refusal !== undefined
              ? refusal
              : plan.targets.length === 0
                ? request.source === null
                  ? "Nothing to replay: no source in the path."
                  : `Nothing to replay: routing sends ${request.source} nowhere.`
                : plan.targets.length === 1
                  ? "Sent now to this destination only:"
                  : `Sent now to these ${plan.targets.length} destinations only:`;
      const recipients =
        plan !== null && refusal === undefined && plan.targets.length > 0
          ? h.ul
              .attr("data-slot", "replay-recipients")
              .class(cn("divide-y rounded-md border text-sm"))
              .children(
                plan.targets.map((target) =>
                  recipientRow({
                    destination: target.destination,
                    reach: ReplayWords.reachOf(target),
                    impact: ReplayWords.impactOf(target),
                    impactWords: ReplayWords.impactWords(target),
                    duplicates: ReplayWords.duplicates(target),
                    addressChanged: target.addressChanged,
                  }),
                ),
              )
          : undefined;
      const summary =
        plan !== null && confirmable ? ReplayWords.summary(plan) : "";
      return AlertDialog(h, {
        key: "replay-request",
        props: { open: model.replayAsked === requestId },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => RequestPageMessage.DismissedReplayRequest(),
          Settled: () => undefined,
        },
        view: (alertDialog) =>
          h.div.children(
            alertDialog.portal(h.div)?.children(
              AlertDialogBackdrop(h, alertDialog, {
                class: cn("data-[ending-style]:transition-none"),
              }),
              AlertDialogViewport(h, alertDialog, {
                class: cn("grid-rows-1"),
              }).children(
                AlertDialogPopup(h, alertDialog, {
                  size: "sm",
                  class: cn(
                    "overflow-y-auto overscroll-contain data-[ending-style]:transition-none",
                  ),
                }).children(
                  h.div
                    .class(
                      cn(
                        "min-h-0 space-y-4 overflow-y-auto overscroll-contain",
                      ),
                    )
                    .attr("tabindex", "0")
                    .children(
                      AlertDialogHeader(h).children(
                        AlertDialogTitle(h, alertDialog).children(
                          `Replay this request in ${h.props.environment}?`,
                        ),
                        description !== undefined &&
                          AlertDialogDescription(h, alertDialog).children(
                            description,
                          ),
                        model.replayPlanError !== null &&
                          Hint(h, { tone: "destructive" })
                            .attr("role", "alert")
                            .children(model.replayPlanError),
                      ),
                      recipients,
                      summary !== "" &&
                        h.p
                          .attr("data-slot", "replay-summary")
                          .class(cn("text-sm text-muted-foreground"))
                          .children(summary),
                    ),
                  AlertDialogFooter(h, { class: cn("shrink-0") }).children(
                    // Focus starts on the answer that changes nothing.
                    alertDialog
                      .initialFocus(
                        alertDialog.close(
                          h.button.class(
                            buttonVariants({ variant: "outline" }),
                          ),
                        ),
                      )
                      .children(
                        confirmable || plan === null ? "Cancel" : "Close",
                      ),
                    plan !== null &&
                      confirmable &&
                      Button(h, {
                        onPress: RequestPageMessage.ConfirmedReplayRequest(),
                      }).children(ReplayWords.confirmLabel(plan)),
                  ),
                ),
              ),
            ),
          ),
      });
    };

    const content = AsyncResult.match(h.queries.request, {
      onInitial: () => Loading(h, { shape: "detail" }),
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
                AppRoute.Request({
                  params: route.params,
                  search: shownSearch,
                }),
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
        BreadcrumbLink(h, { href: requests }).children("Webhooks"),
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
    GetReplayPlan.layer,
    ListMembers.layer,
    PlanReplay.layer,
    PlanDeliveryReplay.layer,
    ReplayRequest.layer,
    ReplayDelivery.layer,
    CancelDelivery.layer,
    CheckRequest.layer,
  ]),
);
