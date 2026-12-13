/**
 * Get started connects a provider with signature checks before showing
 * its webhook URL. A sample event and curl remain separate, explicit ways
 * to try the delivery loop. Once a request arrives its checks and delivery
 * status come from the live environment.
 *
 * A selected provider stays selected as unrelated requests arrive. Only
 * the sample path ever dispatches the first event after connecting.
 *
 * The address may ask for the provider picker itself (`way=provider`), as
 * Webhooks' Connect provider does: then it opens on the picker however far
 * the environment has come, instead of the steps of its first webhook.
 * Without a `way` it goes on from where the environment is.
 *
 * Whether connecting replays an example rests on its own deliveries, so
 * its form cannot be sent until they are read: a connection made first
 * would add the destination after the example arrived, and nothing would
 * send it there. Should one still land first (another example arriving
 * while the form is sent), the replay is decided when they are read.
 */
import { Provider } from "@durablehooks/api/Providers";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Button, buttonVariants } from "#ui/button";
import { Card, CardContent } from "#ui/card";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Dot, Status } from "#ui/status";
import { Loading } from "#ui/state";
import { Step, StepBody, StepResult, Steps, StepTitle } from "#ui/steps";
import { InfoTip } from "#ui/tooltip";
import { ConnectForm } from "../../components/ConnectForm.ts";
import { failureOf } from "../../components/Parts.ts";
import { Copyable } from "../../components/Copyable.ts";
import { ProviderName } from "../../components/Provider.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as Verdict from "../../domain/Verdict.ts";
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
import * as Local from "../../domain/Local.ts";
import * as Setup from "../../domain/Setup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetProviders } from "../../queries/GetProviders.ts";
import { GetPresence } from "../../queries/GetPresence.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { requestOwn } from "../../queries/GetTimeline.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import { ListRequestDeliveries } from "../../queries/ListRequestDeliveries.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import {
  DeliveriesTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { Clipboard } from "../../services/Clipboard.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { sampleBody } from "../sources/TestEventSection.ts";
import { ProviderSetup } from "../connections/ProviderForm.ts";
import { ProviderPicker, setupLink } from "./ProviderPicker.ts";
import { SetupReplay } from "./SetupReplay.ts";
import { SetupTarget } from "./SetupTarget.ts";

// A source called hello is also a valid provider name. Only the example
// selected by the developer can skip the choice of signature check.
const isSample = (
  way: Setup.Way | undefined,
  request: RequestListEntry | undefined,
) =>
  request?.source === Setup.firstSource &&
  ((way === "curl" && request.eventType === "hello.sent") ||
    (way === "test" && request.test));

/** An example, curl or the test event: Get started shows `hello`'s newest. */
const sampled = (way: Setup.Way | undefined) =>
  way === "curl" || way === "test";

/**
 * The delivery Get started shows: the newest of the request on screen,
 * never another request's, such as a read still answering for an earlier
 * request.
 */
const deliveryOf = (
  request: RequestListEntry | undefined,
  deliveries: ReadonlyArray<Delivery> | undefined,
): Delivery | undefined =>
  request === undefined
    ? undefined
    : deliveries?.filter((each) => each.requestId === request.id).at(-1);

const automaticProvider = Schema.is(Provider);
const SetupRoute = AppRoute.subset(["Setup"]);

/**
 * What connecting `hello` does for the request on screen: replay it, leave
 * it, or wait for its own deliveries (`own`, `undefined` until read), which
 * decide. Only an example with no delivery by its counts or its own, and
 * not held, is replayed (`Setup.replayAfterConnect`).
 */
const afterConnect = (
  way: Setup.Way | undefined,
  newest: RequestListEntry | undefined,
  own: ReadonlyArray<Delivery> | undefined,
): "replay" | "leave" | "wait" => {
  if (
    newest === undefined ||
    !isSample(way, newest) ||
    newest.deliveries.pending +
      newest.deliveries.delivered +
      newest.deliveries.failed >
      0
  ) {
    return "leave";
  }
  if (own === undefined) {
    return "wait";
  }
  return Setup.replayAfterConnect({
    source: Setup.firstSource,
    newest,
    latest: deliveryOf(newest, own),
  })
    ? "replay"
    : "leave";
};

/** The newest of something, a list of one: none, or that one. */
const one = (environmentId: EnvironmentId) => ({
  environmentId,
  since: "all" as const,
  limit: 1,
});

/** The read of the newest request: whether anything was received. */
export const newestArgs = one;

/**
 * The read of the newest delivery, whatever became of it, on provider
 * setup, where the request on screen is the environment's newest.
 */
export const latestArgs = one;

/** The read of one delivered delivery: whether setting up is done. */
export const deliveredArgs = (environmentId: EnvironmentId) => ({
  ...one(environmentId),
  status: "delivered" as const,
});

export const SetupPageMessage = UiSchema.TaggedEnum({
  ClickedSendTestEvent: {},
  SucceededSendTestEvent: {},
  FailedSendTestEvent: { message: Schema.String },
  /** A done step's action: show its control again. */
  ClickedReopen: { step: Setup.StepId },
  /** The form connected a source to a destination. */
  Connected: {
    source: Schema.String,
    destination: Schema.String,
    url: Schema.String,
  },
  PreparedSource: { source: Schema.String },
  SucceededReplay: {},
  FailedReplay: { message: Schema.String },
  /** The example's own deliveries were read, or failed to be. */
  ReadOwn: {},
  ClickedReadOwnAgain: {},
  ClickedCopyPrompt: {},
  CompletedCopyPrompt: { copied: Schema.Boolean },
  CompletedPromptReset: {},
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/**
 * Sends the small sample `dh trigger` sends to the source `hello`, as a
 * test event: the service receives it as any webhook, marked as a test.
 * The request it makes is pushed while the page is Live, and otherwise
 * read again by what this invalidates.
 */
export class SendFirstTestEvent extends Command.Service<SendFirstTestEvent>()(
  "setup/SendFirstTestEvent",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: SetupPageMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [DeliveriesTag, VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source }) =>
        Effect.gen(function* () {
          const name = yield* decodeSource(source);
          return yield* api.sources.test({
            params: { environmentId, source: name },
            payload: {
              body: sampleBody(source, yield* DateTime.now),
              headers: { "content-type": "application/json" },
            },
          });
        }).pipe(
          Effect.match({
            onSuccess: () => SetupPageMessage.SucceededSendTestEvent(),
            onFailure: (error) =>
              SetupPageMessage.FailedSendTestEvent({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * Replays the newest request once its source is connected, so its
 * delivery to the new destination is made and sent (`Setup.replayAfterConnect`
 * decides when). Only to the destination the person just connected, the
 * one the form showed: a destination routing gained meanwhile, from `dh`
 * or another tab, gets nothing nobody asked for.
 */
export class ReplayFirstRequest extends Command.Service<ReplayFirstRequest>()(
  "setup/ReplayFirstRequest",
  {
    args: {
      environmentId: EnvironmentId,
      requestId: RequestId,
      destination: Schema.String,
      pushed: Schema.Boolean,
    },
    success: SetupPageMessage,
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
      return ({ environmentId, requestId, destination }) =>
        api.requests
          .replayPlan({
            params: { environmentId, requestId },
            query: { destination },
          })
          .pipe(
            // Only a first delivery was requested. A concurrent delivery,
            // removal or retarget after this read must not send another.
            Effect.flatMap(({ routingVersion }) =>
              api.requests.replay({
                params: { environmentId, requestId },
                payload: {
                  destination,
                  expect: {
                    routingVersion,
                    targets: [{ destination, delivery: null }],
                  },
                },
              }),
            ),
            Effect.match({
              onSuccess: () => SetupPageMessage.SucceededReplay(),
              onFailure: (error) =>
                SetupPageMessage.FailedReplay({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The replay after connecting, of the request on screen. */
const replayFirst = (
  props: {
    readonly route: {
      readonly params: { readonly environmentId: EnvironmentId };
    };
    readonly freshness: WatchRules.Freshness;
  },
  requestId: RequestId,
  destination: string,
) =>
  ReplayFirstRequest.make({
    environmentId: props.route.params.environmentId,
    requestId,
    destination,
    pushed: WatchRules.pushes(props.freshness),
  });

/**
 * Reads an example's own deliveries again, after a read that failed: they
 * decide whether connecting replays it, so its form waits for them.
 */
export class ReadOwnDeliveriesAgain extends Command.Service<ReadOwnDeliveriesAgain>()(
  "setup/ReadOwnDeliveriesAgain",
  {
    args: { environmentId: EnvironmentId, requestId: RequestId },
    invalidates: (args) => [ListRequestDeliveries.entry(args)],
  },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/**
 * Copies a provider-specific brief without exporting the ingest URL. The dashboard's origin, which
 * serves the docs it links to, is the page's own, read here rather than
 * in the view.
 */
export class CopyAgentPrompt extends Command.Service<CopyAgentPrompt>()(
  "setup/CopyAgentPrompt",
  {
    args: {
      source: Schema.optionalKey(PresetName),
      relay: Schema.optionalKey(EnvironmentId),
    },
    success: SetupPageMessage,
  },
) {
  /** The copy, on whatever clipboard and origin it is given. */
  static readonly layerWith = (origin: () => string) =>
    this.toLayer(
      Effect.gen(function* () {
        const clipboard = yield* Clipboard;
        return (input) =>
          Effect.map(
            Effect.flatMap(
              Effect.sync(() =>
                AgentPrompt.build({ ...input, origin: origin() }),
              ),
              clipboard.write,
            ),
            (copied) => SetupPageMessage.CompletedCopyPrompt({ copied }),
          );
      }),
    );

  static readonly layer = this.layerWith(() => globalThis.location.origin).pipe(
    Layer.provide(Clipboard.layer),
  );
}

/** How long the button says "Copied". */
export const ResetPromptCopied = Command.make(
  "setup/ResetPromptCopied",
  { mode: "switch" },
  () =>
    Effect.as(
      Effect.sleep("2 seconds"),
      SetupPageMessage.CompletedPromptReset(),
    ),
);

/** What a successful read says, or `undefined` before or after a failure. */
const valueOf = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | undefined =>
  AsyncResult.isSuccess(result) ? result.value : undefined;

export const SetupPageNoDeps = Html.component({
  name: "SetupPage",
  props: Schema.Struct({
    route: SetupRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
    /** False on a stack with sign-in off: no members to invite. */
    signIn: Schema.Boolean,
    /**
     * Set when this is the person's own local environment (every
     * environment, with sign-in off), as the Overview has it: what
     * connecting a machine needs. `null` for any other.
     */
    local: Schema.NullOr(
      Schema.Struct({
        signIn: Schema.Boolean,
        slug: Schema.String,
        machine: Schema.NullOr(LinkedMachine),
        api: Schema.NullOr(Schema.String),
      }),
    ),
    /**
     * The workspace whose own local environment **On my machine** opens
     * (`SetupTarget.ts`): given on a shared environment of a signed-in
     * person, and on no other.
     */
    localWorkspace: Schema.optional(WorkspaceId),
  }),
  model: Schema.Struct({
    /** A done step whose control the person opened again. */
    reopened: Schema.NullOr(Setup.StepId),
    /** Why the last test event was not sent. */
    testError: Schema.NullOr(Schema.String),
    /** Why the replay after connecting failed. */
    replayError: Schema.NullOr(Schema.String),
    /**
     * `hello` was connected, to this destination, before the example's own
     * deliveries were read: whether it is replayed to it is decided once
     * they are, and only once.
     */
    awaitingOwn: Schema.NullOr(Schema.String),
    /** The agent prompt was copied a moment ago. */
    promptCopied: Schema.Boolean,
  }),
  message: SetupPageMessage,
  // A restored page never sends on its own: only a connection made on it.
  restore: (model) => ({ ...model, promptCopied: false, awaitingOwn: null }),
  queries: {
    providers: {
      query: GetProviders,
      args: ({ props }) =>
        props.signIn && automaticProvider(props.route.search.provider)
          ? { environmentId: props.route.params.environmentId }
          : undefined,
    },
    newest: {
      query: ListRequests,
      args: ({ props }) => ({
        ...newestArgs(props.route.params.environmentId),
        ...(sampled(props.route.search.way)
          ? { source: Setup.firstSource }
          : {}),
      }),
    },
    latest: {
      query: ListDeliveries,
      args: ({ props }) =>
        sampled(props.route.search.way)
          ? undefined
          : latestArgs(props.route.params.environmentId),
    },
    // An example's request is `hello`'s newest, and the environment's newest
    // delivery can be another source's: its own deliveries are read instead.
    // Another request shows nothing until its own are read.
    own: {
      query: ListRequestDeliveries,
      dropPrevious: true,
      onChange: (result) =>
        AsyncResult.isInitial(result) ? undefined : SetupPageMessage.ReadOwn(),
      args: ({ props, queries }) => {
        const newest = valueOf(queries.newest)?.items[0];
        return sampled(props.route.search.way) && newest !== undefined
          ? {
              environmentId: props.route.params.environmentId,
              requestId: newest.id,
            }
          : undefined;
      },
    },
    delivered: {
      query: ListDeliveries,
      args: ({ props }) => deliveredArgs(props.route.params.environmentId),
    },
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // Only on the person's own local environment: who is listening.
    presence: {
      query: GetPresence,
      args: ({ props }) =>
        props.local === null
          ? undefined
          : { environmentId: props.route.params.environmentId },
    },
    // Whether members can be invited: only where mail is sent.
    methods: {
      query: GetSignInMethods,
      args: ({ props }) => (props.signIn ? {} : undefined),
    },
  },
}).make({
  init: () => ({
    reopened: null,
    testError: null,
    replayError: null,
    awaitingOwn: null,
    promptCopied: false,
  }),
  update: {
    ClickedSendTestEvent: ($) =>
      $.evolve({ testError: null }).run(
        SendFirstTestEvent.make({
          environmentId: $.props.route.params.environmentId,
          source: Setup.firstSource,
          pushed: WatchRules.pushes($.props.freshness),
        }),
      ),
    SucceededSendTestEvent: ($) => $.evolve({ testError: null }),
    FailedSendTestEvent: ($, { message }) => $.evolve({ testError: message }),
    ClickedReopen: ($, { step }) => $.evolve({ reopened: step }),
    PreparedSource: ($, { source }) =>
      $.run(
        Router.push(
          AppRoute,
          AppRoute.Source({
            params: {
              environmentId: $.props.route.params.environmentId,
              source,
            },
          }),
        ).pipe(Command.asNoop),
      ),
    Connected: ($, { source, destination }) => {
      const newest = valueOf($.queries.newest)?.items[0];
      const decided =
        source === Setup.firstSource
          ? afterConnect(
              $.props.route.search.way,
              newest,
              valueOf($.queries.own),
            )
          : "leave";
      const next = $.evolve({
        reopened: null,
        replayError: null,
        awaitingOwn: decided === "wait" ? destination : null,
      });
      return decided === "replay" && newest !== undefined
        ? next.run(replayFirst($.props, newest.id, destination))
        : next;
    },
    ReadOwn: ($) => {
      const destination = $.model.awaitingOwn;
      if (destination === null) {
        return $.model;
      }
      const newest = valueOf($.queries.newest)?.items[0];
      const decided = afterConnect(
        $.props.route.search.way,
        newest,
        valueOf($.queries.own),
      );
      if (decided === "wait") {
        return $.model;
      }
      const next = $.evolve({ awaitingOwn: null });
      return decided === "replay" && newest !== undefined
        ? next.run(replayFirst($.props, newest.id, destination))
        : next;
    },
    ClickedReadOwnAgain: ($) => {
      const newest = valueOf($.queries.newest)?.items[0];
      return newest === undefined
        ? $.model
        : $.run(
            ReadOwnDeliveriesAgain.make({
              environmentId: $.props.route.params.environmentId,
              requestId: newest.id,
            }),
          );
    },
    SucceededReplay: ($) => $.evolve({ replayError: null }),
    FailedReplay: ($, { message }) => $.evolve({ replayError: message }),
    ClickedCopyPrompt: ($) => {
      const { route, local } = $.props;
      const verified = valueOf($.queries.newest)?.items[0]?.verification;
      const selected =
        (route.search.way ?? "provider") === "provider"
          ? route.search.provider
          : undefined;
      const source = Setup.providerOf(
        selected ??
          (verified?.status === "verified" ? verified.scheme : undefined),
      )?.name;
      return $.run(
        CopyAgentPrompt.make({
          ...(source ? { source } : {}),
          ...(local?.signIn ? { relay: route.params.environmentId } : {}),
        }),
      );
    },
    CompletedCopyPrompt: ($, { copied }) =>
      copied
        ? $.evolve({ promptCopied: true }).run(ResetPromptCopied.make())
        : $.model,
    CompletedPromptReset: ($) => $.evolve({ promptCopied: false }),
  },
  head: () => [Head.title("Get started")],
  view: (h, model) => {
    const { route, now, ingest, freshness, local, signIn } = h.props;
    const { environmentId } = route.params;
    const way = route.search.way ?? "provider";
    const chosen =
      way === "provider" ? Setup.providerOf(route.search.provider) : undefined;
    const other = way === "provider" && route.search.provider === "other";
    // Asked for by the address, not reached by default: the picker opens
    // even once the environment has its steps.
    const picking = route.search.way === "provider";
    const pushed = WatchRules.pushes(freshness);

    const newest = valueOf(h.queries.newest)?.items[0];
    // A failed read being tried again is checking, not failed.
    const ownFailure = h.queries.own.waiting
      ? undefined
      : failureOf(h.queries.own);
    const latest = deliveryOf(
      newest,
      sampled(way) ? valueOf(h.queries.own) : valueOf(h.queries.latest)?.items,
    );
    const held =
      newest?.held === true ||
      Verdict.markOf(newest?.verification ?? null) === "held";
    const deliveredPage = valueOf(h.queries.delivered);
    const routing = valueOf(h.queries.routing);
    const presence = valueOf(h.queries.presence);
    const connection =
      local === null ? undefined : Local.connectionOf(local.machine, presence);

    // A machine is called for on the person's own local environment: on a
    // hosted stack, where its destinations are added through one, and
    // with sign-in off once routing sends through one.
    const listening = Setup.listeningOf({
      whose: local === null ? "other" : "own",
      signIn: local?.signIn ?? signIn,
      routing,
      online: connection?._tag === "Online",
    });
    const connected = Setup.connectionOf(routing, newest?.source ?? null);
    const all = Setup.steps({
      received: newest !== undefined,
      connected: connected !== undefined,
      listening,
      delivered:
        newest !== undefined &&
        !held &&
        (newest.deliveries.delivered > 0 ||
          latest?.status === "delivered" ||
          deliveredPage?.items[0]?.requestId === newest.id),
    });
    const now_ = Setup.current(all);
    const connectOpen = all.some(
      (each) =>
        each.id === "connect" && Setup.isOpen(each, now_, model.reopened),
    );
    const source = sourceOf(newest);
    const stack: Local.Stack = {
      signIn: local?.signIn ?? signIn,
      api: local?.api ?? null,
    };
    const via = Setup.viaOf(local);

    /** The quiet action of a done step: show its control again. */
    const again = (step: Setup.StepId, label: string) =>
      model.reopened !== step &&
      Button(h, {
        variant: "ghost",
        size: "sm",
        onPress: SetupPageMessage.ClickedReopen({ step }),
      }).children(label);

    /** A line that says what the step waits for, read out when it changes. */
    const statusLine = () =>
      h.div
        .attrs({ role: "status", "aria-live": "polite" })
        .class(cn("mt-3 flex min-w-0 items-center gap-2 text-sm"));

    const waiting = (text: string) =>
      Status(h, { class: cn("text-muted-foreground") }).children(
        Dot(h, { tone: "warning", class: cn("animate-pulse") }),
        text,
      );

    /** The newest request as a row: what it was, from where, when. */
    const requestRow = (request: RequestListEntry) =>
      h.a
        .attrs({
          "data-slot": "newest-request",
          href: href(
            AppRoute.Request({
              params: { environmentId, requestId: request.id },
            }),
          ),
        })
        .class(
          cn(
            "flex min-w-0 flex-wrap items-center gap-2 rounded-md text-foreground no-underline hover:underline",
          ),
        )
        .children(
          request.test && TestMark(h),
          VerdictMark(h, request.verification),
          h.span
            .class(cn("truncate font-medium"))
            .children(Setup.requestTitle(request)),
          request.source !== null && Code(h).children(request.source),
          h.span
            .class(cn("whitespace-nowrap text-muted-foreground"))
            .children(Format.ago(now, request.receivedAt)),
        );

    /** What the newest delivery last answered, and its timeline. */
    const deliveryRow = (delivery: Delivery) =>
      h.div
        .attr("data-slot", "latest-delivery")
        .class(cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"))
        .children(
          Status(h, { class: cn("text-foreground") }).children(
            Dot(h, { tone: Setup.answerTone(delivery) }),
            Setup.answerLine(delivery, now),
          ),
          Code(h).children(delivery.destination),
          h.a
            .class(buttonVariants({ variant: "outline", size: "sm" }))
            .attr(
              "href",
              href(
                AppRoute.Request({
                  params: { environmentId, requestId: delivery.requestId },
                }),
              ),
            )
            .children("Open timeline"),
          !held &&
            delivery.status === "failed" &&
            SetupReplay(h, {
              key: delivery.id,
              props: {
                environmentId,
                deliveryId: delivery.id,
                requestId: delivery.requestId,
                attempts: delivery.attemptCount,
                destination: delivery.destination,
              },
            }),
        );

    const destinations = Setup.destinationsOf(routing);
    // The provider-specific secret goes through the separate source form.
    // There is no unprotected destination to receive events in the meantime.
    const providerControl = () => {
      if (chosen === undefined && !other)
        return ProviderPicker(h, environmentId, routing);
      return h.div.class(cn("grid min-w-0 gap-4")).children(
        h.div
          .class(cn("flex flex-wrap items-center justify-between gap-2"))
          .children(
            h.h2
              .class(
                cn(
                  "flex items-center gap-2 text-lg font-semibold tracking-tight",
                ),
              )
              .children(chosen ? ProviderName(h, chosen) : "Other provider"),
            TextLink(h, {
              href: setupLink(environmentId, "provider"),
              class: cn("text-sm"),
            }).children("Change provider"),
          ),
        chosen && automaticProvider(chosen.name)
          ? ProviderSetup(
              h,
              { provider: chosen.name, environmentId, via, destinations },
              signIn ? h.queries.providers : undefined,
            )
          : ConnectForm(h, {
              key: chosen?.name ?? "other",
              props: {
                environmentId,
                source: null,
                verify: chosen?.name ?? "choose",
                via,
                destinations,
                pushed,
              },
              onEmit: {
                Connected: ({ source }) =>
                  SetupPageMessage.PreparedSource({ source }),
              },
            }),
        via === "listen" && connection?._tag !== "Online" && listenControl(),
      );
    };

    const sendControl = () => {
      const sending = h.isRunning(SendFirstTestEvent);
      return h.div.class(cn("mt-2 flex flex-col gap-3")).children(
        Segmented(h, {
          label: "How to send",
          class: cn("self-start"),
        }).children(
          Setup.ways.map((each) =>
            SegmentedLink(h, {
              href: setupLink(environmentId, each.way),
              current: each.way === way,
            })
              .key(each.way)
              .children(each.label),
          ),
        ),
        way === "curl"
          ? Copyable(h, {
              key: "curl",
              text: Setup.curlCommand(ingest),
              label: "Copy the command",
              class: cn("mt-0"),
            })
          : way === "test"
            ? h.div.key("test").children(
                Button(h, {
                  loading: sending,
                  onPress: SetupPageMessage.ClickedSendTestEvent(),
                }).children(sending ? "Sending…" : "Send test event"),
                model.testError !== null &&
                  Hint(h, { tone: "destructive", class: cn("mt-2") })
                    .attr("role", "alert")
                    .children(model.testError),
              )
            : providerControl(),
        newest === undefined &&
          way !== "provider" &&
          statusLine().children(waiting("Waiting for a webhook…")),
      );
    };

    const connectControl = () => {
      const sample = isSample(way, newest);
      const verify = sample
        ? undefined
        : Setup.verificationFor(routing, newest?.source ?? null);
      // Shut, not taken away: what was typed, and a connection being
      // made, stay.
      const shut = sample && !AsyncResult.isSuccess(h.queries.own);
      return h.div.class(cn("mt-2 grid gap-2")).children(
        h.fieldset
          .attrs({
            "data-slot": "connect-guard",
            disabled: shut ? "" : undefined,
          })
          // Dimmed as a disabled button is: the form looks as shut as it is.
          .class(cn("min-w-0 disabled:cursor-not-allowed disabled:opacity-50"))
          .children(connectForm(sample, verify)),
        shut &&
          (ownFailure === undefined
            ? statusLine().children(waiting("Checking this webhook…"))
            : ownUnread()),
      );
    };

    const connectForm = (
      sample: boolean,
      verify: ReturnType<typeof Setup.verificationFor>,
    ) =>
      ConnectForm(h, {
        key: "connect:" + (newest?.source ?? ""),
        props: {
          environmentId,
          source: newest?.source ?? null,
          ...(verify === undefined ? {} : { verify }),
          via,
          destinations,
          pushed,
        },
        onEmit: {
          Connected: (event) =>
            event.verify !== undefined || !sample
              ? SetupPageMessage.PreparedSource({ source: event.source })
              : SetupPageMessage.Connected(event),
        },
      });

    /** The example's own deliveries could not be read, and Try again. */
    const ownUnread = () =>
      h.div
        .attr("data-slot", "own-unread")
        .class(cn("mt-3 flex flex-wrap items-center gap-2"))
        .children(
          Hint(h, { tone: "destructive" })
            .attr("role", "alert")
            .children(ownFailure?.message ?? "This webhook could not be read."),
          Button(h, {
            variant: "outline",
            size: "sm",
            loading: h.isRunning(ReadOwnDeliveriesAgain),
            onPress: SetupPageMessage.ClickedReadOwnAgain(),
          }).children("Try again"),
        );

    const listenControl = () =>
      h.div.class(cn("mt-2 flex flex-col gap-3")).children(
        Local.steps({
          stack,
          environment: {
            id: environmentId,
            slug: local?.slug ?? environmentId,
          },
        }).map((step) =>
          h.div
            .key(step.id)
            .attr("data-command", step.id)
            .children(
              h.div
                .class(cn("text-xs text-muted-foreground"))
                .children(step.title),
              Copyable(h, {
                key: step.id,
                text: step.command,
                label: `Copy the command: ${step.command}`,
                class: cn("mt-1"),
              }),
            ),
        ),
        statusLine().children(waiting("Waiting for your machine…")),
      );

    const deliverControl = () =>
      held && newest?.source
        ? h.div
            .class(
              cn("mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"),
            )
            .children(
              Status(h).children(Dot(h, { tone: "warning" }), "Held"),
              TextLink(h, {
                href: href(
                  AppRoute.Source({
                    params: { environmentId, source: newest.source },
                  }),
                ),
              }).children("Review verification"),
            )
        : h.div
            .class(cn("mt-1"))
            .children(
              statusLine().children(
                latest === undefined
                  ? waiting("Waiting for a delivery…")
                  : deliveryRow(latest),
              ),
            );

    /** What a done step came to, and its one quiet action. */
    const result = (step: Setup.StepId) => {
      switch (step) {
        case "send":
          // Read out as it changes: where "Waiting for a webhook…" was,
          // and the next one sent replaces it.
          return StepResult(h)
            .attrs({ role: "status", "aria-live": "polite" })
            .children(
              newest !== undefined && requestRow(newest),
              again("send", "Send another"),
            );
        case "connect":
          return StepResult(h).children(
            connected !== undefined &&
              h.span
                .attr("data-slot", "connection")
                .class(cn("flex min-w-0 items-center gap-1.5"))
                .children(
                  Code(h).children(connected.source),
                  h.span.attr("aria-hidden", "true").children("→"),
                  Code(h).children(connected.destination),
                  h.span
                    .class(cn("truncate"))
                    .attr("title", connected.url)
                    .children(connected.url),
                ),
            again("connect", "Add destination"),
          );
        case "listen":
          return StepResult(h).children(
            connection !== undefined &&
              (connection._tag === "Online" || connection._tag === "Offline") &&
              Status(h).children(
                Dot(h, { tone: "success" }),
                connection.machine,
              ),
          );
        case "deliver":
          return StepResult(h).children(
            latest !== undefined && deliveryRow(latest),
          );
      }
    };

    const control = (step: Setup.StepId) => {
      switch (step) {
        case "send":
          return sendControl();
        case "connect":
          return connectControl();
        case "listen":
          return listenControl();
        case "deliver":
          return deliverControl();
      }
    };

    const mail =
      signIn && AsyncResult.isSuccess(h.queries.methods)
        ? h.queries.methods.value.mail
        : false;
    const link = (label: string, to: string) =>
      h.li
        .key(label)
        .children(
          h.a
            .class(
              cn(
                "inline-flex items-center gap-1.5 text-foreground no-underline hover:underline",
              ),
            )
            .attr("href", to)
            .children(label),
        );
    const nextLinks = h.ul
      .attr("data-slot", "next")
      .class(cn("mt-1 flex flex-col gap-1.5 text-sm"))
      .children(
        link(
          newest?.verification?.status === "verified"
            ? "View source"
            : "Verify signatures",
          href(
            AppRoute.Source({
              params: { environmentId, source: connected?.source ?? source },
            }),
          ),
        ),
        link(
          "Set up alerts",
          href(
            AppRoute.Settings({
              params: { environmentId },
              search: { section: "alerts" },
            }),
          ),
        ),
        mail &&
          link(
            "Invite your team",
            href(
              AppRoute.Settings({
                params: { environmentId },
                search: { section: "members" },
              }),
            ),
          ),
      );

    const loaded =
      !AsyncResult.isInitial(h.queries.newest) &&
      !AsyncResult.isInitial(h.queries.routing) &&
      !AsyncResult.isInitial(h.queries.delivered);

    const target =
      (newest === undefined ||
        connected === undefined ||
        chosen !== undefined ||
        other ||
        picking ||
        model.reopened === "connect") &&
      h.props.localWorkspace !== undefined &&
      SetupTarget(h, {
        props: {
          workspaceId: h.props.localWorkspace,
          way: route.search.way,
          provider: route.search.provider,
        },
      });
    return Page(h, { width: "readable" }).children(
      PageHeader(h, {
        title: "Get started",
        actions: [
          Button(h, {
            variant: "outline",
            size: "sm",
            onPress: SetupPageMessage.ClickedCopyPrompt(),
          })
            .attr("data-slot", "copy-agent-prompt")
            .children(
              model.promptCopied ? Icons.Check(h, 13) : Icons.Copy(h, 13),
              model.promptCopied ? "Copied" : "Copy agent prompt",
            ),
        ],
      }),
      target,
      Card(h).children(
        CardContent(h, { class: cn("py-5") }).children(
          !loaded
            ? Loading(h, { shape: "detail" })
            : way === "provider" &&
                (newest === undefined ||
                  chosen !== undefined ||
                  other ||
                  picking)
              ? providerControl()
              : Steps(h, { label: "Get started" }).children(
                  all.map((step, index) => {
                    const open = Setup.isOpen(step, now_, model.reopened);
                    const upcoming = !step.done && step.id !== now_;
                    return Step(h, {
                      number: index + 1,
                      done: step.done,
                      upcoming,
                    })
                      .key(step.id)
                      .attr("data-step", step.id)
                      .children(
                        StepBody(h).children(
                          h.div.class(cn("flex items-center gap-1.5")).children(
                            StepTitle(h, {
                              title: step.title,
                              done: step.done,
                              upcoming,
                            }),
                            step.id === "listen" &&
                              InfoTip(h, {
                                key: "listen-tip",
                                props: {
                                  text: Local.listenTip,
                                  label: "About dh listen",
                                },
                              }),
                          ),
                          step.done && result(step.id),
                          open && control(step.id),
                        ),
                      );
                  }),
                  Step(h, {
                    number: all.length + 1,
                    upcoming: now_ !== undefined,
                  })
                    .key("next")
                    .attr("data-step", "next")
                    .children(
                      StepBody(h).children(
                        StepTitle(h, {
                          title: "Next",
                          upcoming: now_ !== undefined,
                        }),
                        // As any step: nothing of it before it is reached.
                        now_ === undefined && nextLinks,
                      ),
                    ),
                ),
          // Connected before they were read, and their read failed: the
          // replay waits on them, wherever the steps have moved on to.
          model.awaitingOwn !== null &&
            ownFailure !== undefined &&
            !connectOpen &&
            ownUnread(),
          // Said under the steps, not in one: routing may not yet say
          // connected when the replay after connecting fails.
          model.replayError !== null &&
            Hint(h, { tone: "destructive", class: cn("mt-4") })
              .key("replay-error")
              .attr("role", "alert")
              .children(model.replayError),
        ),
      ),
    );
  },
});

/** The source a step names: the newest request's, or `hello` before any. */
const sourceOf = (newest: RequestListEntry | undefined): string =>
  newest?.source ?? Setup.firstSource;

export const SetupPage = SetupPageNoDeps.pipe(
  Component.provide([
    ListRequests.layer,
    ListDeliveries.layer,
    ListRequestDeliveries.layer,
    GetRouting.layer,
    GetPresence.layer,
    GetProviders.layer,
    GetSignInMethods.layer,
    SendFirstTestEvent.layer,
    ReplayFirstRequest.layer,
    ReadOwnDeliveriesAgain.layer,
    CopyAgentPrompt.layer,
  ]),
);
