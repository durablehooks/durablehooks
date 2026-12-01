/**
 * One request: what was received, exactly as it arrived, its verdict, and
 * what became of each delivery it was given: every attempt, and the one to
 * come while a delivery waits for a retry.
 *
 * It is where a person replays by hand: the request, to wherever routing
 * sends its source now, or one delivery of it. Either is another attempt
 * at the same delivery, never a copy.
 *
 * A request its source verified has a Verification card
 * (docs/signatures.md, "The dashboard"): the verdict as a sentence, the
 * check step by step, and on a failure why, the provider's hint and what
 * to do. A held request was given no delivery, and says so where they
 * would be; it is checked again (**Check again**, the single-request
 * endpoint), never replayed, which the API refuses: a replay never goes
 * round the check. What checking again did is said in the endpoint's own
 * four outcomes, until the page is left. A test event says it is one.
 *
 * It is drawn in two places (`layout`): on the request's own page, and in
 * the panel beside the Requests and Deliveries lists (`#ui/split`), which
 * shows the same parts, with the same queries, Commands and rules, laid
 * out for its width: a bar with the identifier, its own page and a close,
 * then the head, the verdict, and the deliveries, body and headers as
 * three tabs of one card. Which request a list has open is the list's
 * (its address); the panel only says it was asked to close (`Closed`).
 */
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import {
  type RequestDetail,
  RequestVerification,
} from "@durablehooks/api/Verdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Tabs } from "@effect/ui-kit";
import { DateTime, Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { SplitPanelBar, SplitPanelBody } from "#ui/split";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { Banner } from "#ui/banner";
import { Button, buttonVariants } from "#ui/button";
import { Card, CardHeader, CardRow, CardTitle } from "#ui/card";
import { Code, CodeBlock, Method, syntax } from "#ui/code";
import * as Icons from "#ui/icons";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Fact, Facts, Key, KeyValues, Value } from "#ui/list";
import { Page, PageHeader } from "#ui/page";
import { Loading, Note, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { TabsIndicator, TabsList, TabsPanel, TabsTab } from "#ui/tabs";
import { Timeline, TimelineItem, TimelineNote } from "#ui/timeline";
import { CopyButton } from "../../components/CopyButton.ts";
import {
  DeliverySummary,
  failureOf,
  Problem,
  stateTones,
} from "../../components/Parts.ts";
import { why } from "../../domain/Attempts.ts";
import * as Curl from "../../domain/Curl.ts";
import * as Format from "#lib/format";
import * as DeliveryState from "../../domain/DeliveryState.ts";
import * as Json from "../../domain/Json.ts";
import {
  GetRequest,
  GetRequestDeliveries,
  requestOwn,
} from "../../queries/GetRequest.ts";
import {
  DeliveriesTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { AppRoute, href } from "../../routes.ts";
import * as CheckAgain from "../../domain/CheckAgain.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as Verdict from "../../domain/Verdict.ts";
import { Copyable } from "../../components/Copyable.ts";
import { ProviderName } from "../../components/Provider.ts";
import {
  CheckSteps,
  Reason,
  TestMark,
  VerdictMark,
} from "../../components/Verification.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { TrySecret } from "./TrySecret.ts";

const RequestRoute = AppRoute.subset(["Request"]);

/** The tabs of the card of what arrived: the panel's has the deliveries too. */
const Pane = Schema.Literals(["deliveries", "body", "headers"]);
const panes = {
  page: ["body", "headers"],
  panel: ["deliveries", "body", "headers"],
} as const;

/** Where it is drawn: on its own page, or in the panel beside a list. */
export const RequestLayout = Schema.Literals(["page", "panel"]);
export type RequestLayout = typeof RequestLayout.Type;

export const RequestPageEvents = UiSchema.TaggedEnum({
  /** The panel's close was pressed: the list closes it. */
  Closed: {},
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
});

const isPane = Schema.is(Pane);

/**
 * The arguments of a command on this page: the request, and whether what
 * it changes is pushed to the page (`WatchRules.pushes`). While it is,
 * the page reads the change it is pushed, in turn, and the command
 * invalidates nothing; otherwise it reads the lists and this request's
 * page again, so the person sees what they did at once.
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
            // What it now is, the deliveries' read again shows.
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

export const RequestPageNoDeps = Html.component({
  name: "RequestPage",
  props: Schema.Struct({
    route: RequestRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off: its commands say `--local`. */
    local: Schema.Boolean,
    /** How fresh the page is kept: while Live, what a command changes is pushed. */
    freshness: WatchRules.Freshness,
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
  }),
  message: RequestPageMessage,
  events: RequestPageEvents,
  queries: {
    request: { query: GetRequest, args: ({ props }) => props.route.params },
    deliveries: {
      query: GetRequestDeliveries,
      args: ({ props }) => props.route.params,
    },
  },
}).make({
  init: ($) => ({
    checked: null,
    checkedFrom: null,
    checkError: null,
    // The panel has no column for the deliveries: they are its first tab.
    pane: $.props.layout === "panel" ? ("deliveries" as const) : "body",
    replayError: null,
    replayedNowhere: false,
    deliveryError: null,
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
  },
  // In a panel the document is still the list's.
  head: ({ props }) =>
    props.layout === "page" ? [Head.title(props.route.params.requestId)] : [],
  view: (h, model) => {
    const { route, now, ingest, local, layout } = h.props;
    const { environmentId, requestId } = route.params;
    const requests = href(AppRoute.Requests({ params: { environmentId } }));
    const inPanel = layout === "panel";

    /** What a destination said: an error says why, a success nothing. */
    const what = (
      delivery: DeliveryDetail["delivery"],
      attempt: Attempt,
      next: Attempt | undefined,
    ) =>
      [
        why(attempt),
        next !== undefined && DeliveryState.followedBy(delivery, attempt, next),
      ]
        .filter((part) => typeof part === "string" && part !== "")
        .join(" · ");

    const attemptLine = (
      delivery: DeliveryDetail["delivery"],
      attempt: Attempt,
      next: Attempt | undefined,
    ) => {
      const failed = why(attempt) !== null;
      const note = what(delivery, attempt, next);
      const elsewhere = DeliveryState.elsewhere(delivery, attempt);
      return TimelineItem(h, { tone: failed ? "destructive" : "success" })
        .key(attempt.id)
        .children(
          h.span.children(`Attempt ${attempt.number}`),
          attempt.outcome._tag === "Responded" &&
            Code(h).children(String(attempt.outcome.status)),
          h.span
            .class(cn("text-muted-foreground"))
            .children(Format.duration(attempt.durationMillis)),
          h.span.class(cn("flex-1")),
          Code(h, { class: cn("text-faint-foreground") })
            .attr("title", Format.moment(attempt.startedAt))
            .children(Format.clock(attempt.startedAt)),
          // Sent before its destination was given the URL it has now.
          elsewhere !== null &&
            TimelineNote(h, { class: cn("truncate") }).children(
              "Sent to ",
              Code(h).attr("title", elsewhere).children(elsewhere),
            ),
          note !== "" && TimelineNote(h).children(note),
        );
    };

    /** The attempt still to be made at a delivery that has had some. */
    const upcomingLine = (state: DeliveryState.DeliveryState, number: number) =>
      TimelineItem(h)
        .key("upcoming")
        .children(
          h.span.children(`Attempt ${number}`),
          h.span
            .class(cn("text-muted-foreground"))
            .children(
              state._tag === "Retrying"
                ? `in ${Format.between(now, state.nextAttemptAt)}`
                : "due now",
            ),
          h.span.class(cn("flex-1")),
          state._tag === "Retrying" &&
            Code(h, { class: cn("text-faint-foreground") })
              .attr("title", Format.moment(state.nextAttemptAt))
              .children(Format.clock(state.nextAttemptAt)),
        );

    const deliveryCard = ({ delivery, attempts }: DeliveryDetail) => {
      const state = DeliveryState.of(delivery, now);
      const replaying = h.isRunning(ReplayDelivery, {
        deliveryId: delivery.id,
      });
      const failure =
        model.deliveryError?.deliveryId === delivery.id
          ? model.deliveryError.message
          : null;
      const last = attempts.at(-1);
      return CardRow(h)
        .key(delivery.id)
        .children(
          h.div.class(cn("flex items-center gap-2")).children(
            Dot(h, { tone: stateTones[state._tag] }),
            h.b
              .class(cn("truncate font-medium"))
              .children(delivery.destination),
            h.span.class(cn("flex-1")),
            h.span.class(cn("text-right text-muted-foreground")).children(
              DeliveryState.headline(state),
              // On a phone the timeline's last line says when.
              state._tag === "Retrying" &&
                h.span
                  .class(cn("max-sm:hidden"))
                  .children(
                    " · ",
                    h.span
                      .attr("title", Format.moment(state.nextAttemptAt))
                      .children(
                        DeliveryState.nextAttempt(now, state.nextAttemptAt),
                      ),
                  ),
            ),
            Button(h, {
              variant: "ghost",
              size: "sm",
              class: cn("-my-1 -mr-1.5"),
              loading: replaying,
              onPress: RequestPageMessage.ClickedReplayDelivery({
                deliveryId: delivery.id,
              }),
            })
              .attr(
                "aria-label",
                `Replay the delivery to ${delivery.destination}`,
              )
              .children(Icons.Replay(h), "Replay"),
          ),
          Code(h, {
            class: cn(
              "mt-0.5 mb-2.5 ml-4 block truncate text-muted-foreground",
            ),
          })
            .attr("title", delivery.url)
            .children(delivery.url),
          attempts.length === 0
            ? h.p
                .class(cn("ml-4 text-xs text-muted-foreground"))
                .children("No attempt has been made yet.")
            : Timeline(h).children(
                attempts.map((attempt, index) =>
                  attemptLine(delivery, attempt, attempts[index + 1]),
                ),
                delivery.status === "pending" &&
                  last !== undefined &&
                  upcomingLine(state, last.number + 1),
              ),
          failure !== null &&
            Hint(h, { tone: "destructive", class: cn("mt-2 ml-4") })
              .attr("role", "alert")
              .children(failure),
        );
    };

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
     * What became of the request's deliveries: a note when its verdict
     * matters to them, and a card per delivery; for a held request, that
     * it was given none, and the way out of being held.
     */
    const deliveries = (request: RequestDetail) => {
      const deliveriesNote = Verdict.deliveriesNote(request.verification);
      return [
        deliveriesNote !== null &&
          !request.held &&
          h.p
            .attr("data-slot", "deliveries-note")
            .class(
              cn(
                "flex items-start gap-2 border-b bg-warning/10 px-4 py-2.5 text-xs",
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
        request.held && deliveriesNote !== null
          ? State(h, {
              title: deliveriesNote.title,
              text: deliveriesNote.text,
              action: checkAgainButton("outline"),
            }).attr("data-slot", "held")
          : AsyncResult.match(h.queries.deliveries, {
              onInitial: () => Loading(h),
              onFailure: (failed) => Problem(h, failureOf(failed)),
              onSuccess: ({ value }) =>
                value.length === 0
                  ? State(h, {
                      title: "Sent nowhere",
                      text:
                        request.source === null
                          ? "The path names no source, so no connection could match it."
                          : `No connection sent "${request.source}" anywhere when this arrived.`,
                      action: h.a
                        .class(
                          buttonVariants({
                            variant: "outline",
                            size: "sm",
                          }),
                        )
                        .attr(
                          "href",
                          href(
                            AppRoute.Connections({
                              params: { environmentId },
                            }),
                          ),
                        )
                        .children("See connections"),
                    })
                  : value.map(deliveryCard),
            }),
      ] as const;
    };

    /**
     * The request as it arrived, in two panes, and in a panel its
     * deliveries first, as a third. The tabs sit in the card's head, and
     * the line under the current one lies on the head's own rule.
     */
    const received = (request: RequestDetail) =>
      Tabs(h, {
        props: {
          value: model.pane,
          tabs: panes[layout].map((value) => ({ value })),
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
          return tabs.root(Card(h, { class: cn("overflow-hidden") })).children(
            CardHeader(h, { class: cn("py-0 pr-3 pl-1") }).children(
              TabsList(h, tabs, {
                class: cn("gap-0 data-[orientation=horizontal]:border-b-0"),
              }).children(
                inPanel &&
                  tab(
                    "deliveries",
                    "Deliveries",
                    request.held || !AsyncResult.isSuccess(h.queries.deliveries)
                      ? undefined
                      : h.queries.deliveries.value.length,
                  ),
                tab("body", "Body"),
                tab("headers", "Headers", Object.keys(request.headers).length),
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
            inPanel &&
              TabsPanel(h, tabs, { value: "deliveries" })?.children(
                ...(model.pane === "deliveries" ? deliveries(request) : []),
              ),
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
     * reason it already gave is not said twice. It comes and goes, so it is keyed: what follows it (the
     * commands, each with its copy button) is then never drawn anew.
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
     * The Verification card: the verdict as a sentence, why it failed and
     * what to do, a secret to test in the page, and the check step by step
     * beside it, under the provider it was checked as.
     */
    const verificationCard = (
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
      const shown = Verdict.checkedAs(verification.scheme);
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
            CardTitle(h).children("Verification"),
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
                          pushed: WatchRules.pushes(h.props.freshness),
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
              h.div.class(cn("min-w-0")).children(
                h.h3
                  .class(cn("mb-1.5 text-xs font-medium text-muted-foreground"))
                  .children("Checked as"),
                ProviderName(h, shown, {
                  caption: shown.caption,
                  class: cn("mb-3 flex"),
                }),
                CheckSteps(h, verification.check),
              ),
            ),
        );
    };

    /** The request, once read, as the page or the panel lays it out. */
    const loaded = (request: RequestDetail) => {
      const path =
        request.query === ""
          ? request.path
          : `${request.path}?${request.query}`;
      const owed = AsyncResult.isSuccess(h.queries.deliveries)
        ? h.queries.deliveries.value
        : undefined;
      const counts = { pending: 0, delivered: 0, failed: 0 };
      const replayingRequest = h.isRunning(ReplayRequest);
      for (const { delivery } of owed ?? []) counts[delivery.status] += 1;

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
      // Keyed, as they come and go: what follows them is then never drawn
      // anew.
      const replayed = [
        model.replayError !== null &&
          Hint(h, { tone: "destructive", class: cn("-mt-2 mb-3") })
            .key("replay-error")
            .attr("role", "alert")
            .children(model.replayError),
        model.replayedNowhere &&
          Banner(h)
            .key("replayed-nowhere")
            .attr("role", "status")
            .children(
              request.source === null
                ? "Nothing replayed: the path names no source, so routing sends this request nowhere."
                : `Nothing replayed: routing sends "${request.source}" nowhere. Connect it to a destination, then replay it again.`,
            ),
      ] as const;
      // What checking again did stays when the card goes: a request
      // released because its source no longer verifies has no verdict.
      const verdict =
        request.verification !== null
          ? verificationCard(request, request.verification)
          : h.div.class(cn("mb-4 empty:hidden")).children(checkedAgain());

      if (inPanel) {
        return [
          h.div.class(cn("mb-4")).children(
            h.div.class(cn("flex min-w-0 items-center gap-2.5")).children(
              h.h2
                .class(cn("truncate text-lg font-semibold tracking-tight"))
                .attr("title", path)
                .children(
                  Method(h, { class: cn("text-sm") }).children(request.method),
                  path,
                ),
              request.source !== null && Badge(h).children(request.source),
              request.test && TestMark(h),
            ),
            h.p
              .attr("data-slot", "facts")
              .class(cn("mt-0.5 text-muted-foreground"))
              .children(
                [
                  Format.moment(request.receivedAt),
                  Format.bytes(request.body.byteLength),
                  request.headers["content-type"],
                ]
                  .filter((part) => part !== undefined)
                  .join(" · "),
              ),
            h.div
              .class(cn("mt-3 flex flex-wrap items-center gap-2"))
              .children(replay, curl),
          ),
          ...replayed,
          verdict,
          received(request),
        ];
      }

      return [
        PageHeader(h, {
          title: [
            Method(h, { class: cn("text-sm") }).children(request.method),
            path,
          ],
          beside: [
            request.source !== null && Badge(h).children(request.source),
            request.test && TestMark(h),
          ],
          actions: [curl, replay],
        }),
        ...replayed,
        Facts(h).children(
          Fact(h, {
            label: "Received",
            value: Format.moment(request.receivedAt),
          }),
          Fact(h, {
            label: "Deliveries",
            value: request.held
              ? Status(h).children(
                  Dot(h, { tone: "destructive" }),
                  "Not delivered: held",
                )
              : owed === undefined
                ? "…"
                : DeliverySummary(h, counts),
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
        verdict,
        h.div
          .class(cn("grid grid-cols-11 items-start gap-4 max-md:grid-cols-1"))
          .children(
            Card(h, { class: cn("col-span-5 max-md:col-span-1") }).children(
              CardHeader(h).children(CardTitle(h).children("Deliveries")),
              ...deliveries(request),
            ),
            h.div
              .class(cn("col-span-6 min-w-0 max-md:col-span-1"))
              .children(received(request)),
          ),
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
          h.a
            .class(buttonVariants({ variant: "ghost", size: "icon-sm" }))
            .attrs({
              href: href(route),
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
    GetRequestDeliveries.layer,
    ReplayRequest.layer,
    ReplayDelivery.layer,
    CheckRequest.layer,
  ]),
);
