/**
 * **Check N again**, on a source's screen: the webhooks from it that are
 * held now, checked again with the secrets in force now
 * (docs/signatures.md, "Checking again"), once the person has reviewed
 * what that does and confirmed it, and what came of it, in one line.
 *
 * Checking again sends: each request that passes is released to every
 * destination routing gives its source, at once. So the button opens a
 * review first, never a send:
 *
 * - The review is read fresh when it opens (`ReviewHeld`): how many of
 *   the sender's webhooks are held, and how many test events, each with
 *   the newest one's identifier. What a live page pushes while it is open
 *   never widens it: the dialog says what was read then, and only that is
 *   sent.
 * - It says the scope, the count, whether test events are in it (left out
 *   unless the person ticks them in: they were made to fail on purpose),
 *   and the destinations by name, `via dh listen` for a machine, or that
 *   it goes nowhere. Focus starts on **Cancel**; Escape and Cancel send
 *   nothing.
 * - Confirmed, the scope goes to the server with every batch (`through`,
 *   `origin`, `expect`, `routingVersion`): a webhook held after the review
 *   is newer than `through`, and if routing now sends a release elsewhere
 *   the batch is refused with nothing written, and the run stops.
 * - It fails closed: a review that cannot be read, destinations that
 *   cannot be read (routing unread), or destinations that changed while
 *   it was open, offer no confirmation until it is reviewed again.
 *
 * The bulk endpoint takes a hundred a call and answers where to go on
 * from. This asks one batch at a time, each once the last has answered,
 * until the API says none is left or a batch moves nowhere
 * (`CheckAgain.nextFrom`), adding each to a tally kept in the Model, since
 * it is what the person's press did. The tally says deliveries were
 * queued, never that the app answered: that is on each request. Each
 * batch changes verdicts and makes deliveries, so it invalidates both,
 * and every request's own page, unless the page is Live: then each change
 * is pushed, and read there. The source's screen keeps this alive while
 * it is out of view (`h.keepAlive`), so a run and its tally outlive the
 * count falling to none. The command that does the same from a terminal
 * is in the screen's one `CLI` disclosure, not beside the button.
 */
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { ExpectedTarget } from "@durablehooks/delivery/application/CheckedAgain";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog, type AlertDialogParts } from "@effect/ui-kit";
import { Effect, Layer, Schema } from "effect";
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
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { InfoTip } from "#ui/tooltip";
import * as CheckAgain from "../../domain/CheckAgain.ts";
import {
  DeliveriesTag,
  RequestTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { Recipient, recipientName } from "./TestEventSection.ts";

/**
 * What the review read of one kind of held request: how many (up to a
 * page, `more` past it) and the newest one's identifier, which bounds
 * what a confirmed check may take.
 */
export const HeldScope = Schema.Struct({
  count: Schema.Int,
  more: Schema.Boolean,
  newest: Schema.NullOr(RequestId),
});
export type HeldScope = typeof HeldScope.Type;

/** What the review says, as the dialog draws it. */
export const Review = Schema.Union([
  Schema.TaggedStruct("Reading", {
    routingVersion: Schema.NullOr(Schema.Int),
    recipients: Schema.NullOr(Schema.Array(Recipient)),
  }),
  Schema.TaggedStruct("Ready", {
    routingVersion: Schema.Int,
    sender: HeldScope,
    tests: HeldScope,
    /** Where a release goes, as it was when the review was read. */
    recipients: Schema.Array(Recipient),
    /** Whether test events are checked too: only when ticked. */
    includeTests: Schema.Boolean,
  }),
  Schema.TaggedStruct("Unreadable", { message: Schema.String }),
]);
export type Review = typeof Review.Type;

/** The scope a run was confirmed with, sent with every batch. */
export const Scope = Schema.Struct({
  routingVersion: Schema.Int,
  through: RequestId,
  origin: Schema.NullOr(RequestOrigin),
  expect: Schema.Array(ExpectedTarget),
});
export type Scope = typeof Scope.Type;

export const CheckHeldSectionMessage = UiSchema.TaggedEnum({
  ClickedCheckHeld: {},
  ReadHeldReview: { nonce: Schema.Int, sender: HeldScope, tests: HeldScope },
  FailedHeldReview: { nonce: Schema.Int, message: Schema.String },
  ToggledIncludeTests: { include: Schema.Boolean },
  CancelledReview: {},
  ConfirmedCheckHeld: { nonce: Schema.Int },
  SucceededCheckHeldBatch: {
    checked: Schema.Array(RequestCheck),
    next: Schema.NullOr(RequestId),
  },
  FailedCheckHeldBatch: { message: Schema.String },
});

/** The most of each kind the review reads: one page. */
export const reviewPage = 100;

/**
 * Reads what a check would take, fresh: the source's held requests from
 * its sender, and its held test events, each newest first, a page each.
 * A failed verdict with no delivery is held, or a report-mode one routing
 * sent nowhere; each row says which.
 */
export class ReviewHeld extends Command.Service<ReviewHeld>()(
  "requests/ReviewHeld",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      nonce: Schema.Int,
    },
    success: CheckHeldSectionMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, nonce }) => {
        const read = (origin: RequestOrigin) =>
          api.requests
            .list({
              params: { environmentId },
              query: {
                source,
                origin,
                verification: "failed",
                deliveries: "none",
                limit: reviewPage,
              },
            })
            .pipe(
              Effect.map((page): HeldScope => {
                const held = page.items.filter((item) => item.held);
                return {
                  count: held.length,
                  more: page.next !== null,
                  newest: held[0]?.id ?? null,
                };
              }),
            );
        return Effect.all([read("sender"), read("test")]).pipe(
          Effect.match({
            onSuccess: ([sender, tests]) =>
              CheckHeldSectionMessage.ReadHeldReview({ nonce, sender, tests }),
            onFailure: (error) =>
              CheckHeldSectionMessage.FailedHeldReview({
                nonce,
                message: Failure.from(error).message,
              }),
          }),
        );
      };
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** One batch of a source's held requests, checked again within a scope. */
export class CheckHeldBatch extends Command.Service<CheckHeldBatch>()(
  "requests/CheckHeldBatch",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      before: Schema.optional(RequestId),
      scope: Scope,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: CheckHeldSectionMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [VerificationTag, DeliveriesTag, RequestTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, before, scope }) =>
        api.requests
          .verifyHeld({
            params: { environmentId },
            payload: {
              source,
              through: scope.through,
              routingVersion: scope.routingVersion,
              expect: scope.expect,
              ...(scope.origin === null ? {} : { origin: scope.origin }),
              ...(before === undefined ? {} : { before }),
            },
          })
          .pipe(
            Effect.match({
              onSuccess: (batch) =>
                CheckHeldSectionMessage.SucceededCheckHeldBatch({
                  checked: batch.checked,
                  next: batch.next,
                }),
              onFailure: (error) =>
                CheckHeldSectionMessage.FailedCheckHeldBatch({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Whether two lists name the same destinations, reached the same way. */
export const sameRecipients = (
  a: ReadonlyArray<Recipient>,
  b: ReadonlyArray<Recipient>,
): boolean => {
  const key = (recipient: Recipient) =>
    `${recipient.listen ? "listen" : "dispatch"}\u0000${recipient.name}`;
  const left = new Set(a.map(key));
  const right = new Set(b.map(key));
  return left.size === right.size && [...left].every((each) => right.has(each));
};

/** How many a review covers, as a count says it: "3", or "100+". */
export const chosenCount = (
  review: Extract<Review, { _tag: "Ready" }>,
): { readonly count: number; readonly more: boolean } => ({
  count: review.sender.count + (review.includeTests ? review.tests.count : 0),
  more: review.sender.more || (review.includeTests && review.tests.more),
});

/**
 * The scope a review confirms, or why it confirms nothing: nothing in it,
 * destinations unread, or changed since it was read. `recipients` is
 * where routing sends the source now, `null` while it cannot be read.
 */
export const scopeOf = (
  review: Extract<Review, { _tag: "Ready" }>,
  recipients: ReadonlyArray<Recipient> | null,
  routingVersion: number | null,
):
  | { readonly _tag: "Confirmable"; readonly scope: Scope }
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Changed" } => {
  if (recipients === null || routingVersion === null)
    return { _tag: "Unknown" };
  if (
    routingVersion !== review.routingVersion ||
    !sameRecipients(review.recipients, recipients)
  ) {
    return { _tag: "Changed" };
  }
  const newest = [
    review.sender.newest,
    review.includeTests ? review.tests.newest : null,
  ]
    .filter((id): id is RequestId => id !== null)
    .sort()
    .at(-1);
  if (newest === undefined || chosenCount(review).count === 0) {
    return { _tag: "Empty" };
  }
  return {
    _tag: "Confirmable",
    scope: {
      routingVersion: review.routingVersion,
      through: newest,
      origin: review.includeTests ? null : "sender",
      expect: review.recipients.map((recipient) => ({
        destination: recipient.name,
        via: recipient.listen ? ("listen" as const) : ("dispatch" as const),
      })),
    },
  };
};

/** One line of the scope: what is named, then its value, on a line. */
const row = <M>(h: Html.H<M>, name: string, value: View.Input<M>) =>
  h.div
    .class(cn("flex items-baseline justify-between gap-4"))
    .children(h.dt.class(cn("text-muted-foreground")).children(name), value);

const webhooksWord = (count: number, more: boolean) =>
  `${Format.count(count)}${more ? "+" : ""} held ${count === 1 && !more ? "webhook" : "webhooks"}`;

export const CheckHeldSectionNoDeps = Html.component({
  name: "CheckHeldSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    /** Who sends to it, as the review names them: "Polar", "the sender". */
    sender: Schema.String,
    /**
     * How many of the sender's are held now, as the overview says it:
     * "37", or "100+".
     */
    held: Schema.String,
    /** Whether test events are held too, which only a review counts. */
    tests: Schema.Boolean,
    /** Whether checking is offered: a secret to check with, or held ones. */
    offered: Schema.Boolean,
    /**
     * Where routing sends the source now, by name and how; `null` while
     * routing cannot be read, when nothing can be confirmed.
     */
    recipients: Schema.NullOr(Schema.Array(Recipient)),
    /** Drawn on its own, in a card of its own, not inside the failures'. */
    routingVersion: Schema.NullOr(Schema.Int),
    framed: Schema.Boolean,
    /** The page is Live: what a check changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** Batches are being asked for, one after another. */
    running: Schema.Boolean,
    /** Where the batch under way began. */
    before: Schema.optional(RequestId),
    /** The scope the run under way was confirmed with. */
    scope: Schema.NullOr(Scope),
    /** What every batch so far did; `null` before the first confirmation. */
    tally: Schema.NullOr(CheckAgain.Tally),
    error: Schema.NullOr(Schema.String),
    /** The review open, if one is. */
    review: Schema.NullOr(Review),
    /** Which review is open: an answer to an earlier one is ignored. */
    nonce: Schema.Int,
  }),
  message: CheckHeldSectionMessage,
  restore: false,
}).make({
  init: () => ({
    running: false,
    scope: null,
    tally: null,
    error: null,
    review: null,
    nonce: 0,
  }),
  update: {
    // Opens the review, read afresh; never sends.
    ClickedCheckHeld: ($) => {
      if ($.model.running) return $.model;
      const nonce = $.model.nonce + 1;
      return $.set({
        ...$.model,
        review: {
          _tag: "Reading",
          routingVersion: $.props.routingVersion,
          recipients: $.props.recipients,
        },
        nonce,
      }).run(
        ReviewHeld.make({
          environmentId: $.props.environmentId,
          source: $.props.source,
          nonce,
        }),
      );
    },
    ReadHeldReview: ($, { nonce, sender, tests }) => {
      if (nonce !== $.model.nonce || $.model.review?._tag !== "Reading") {
        return $.model;
      }
      const { recipients, routingVersion } = $.model.review;
      return $.set({
        ...$.model,
        review:
          recipients === null || routingVersion === null
            ? {
                _tag: "Unreadable",
                message:
                  "Where these go couldn't be read. Reload, then try again.",
              }
            : {
                _tag: "Ready",
                routingVersion,
                sender,
                tests,
                recipients,
                includeTests: false,
              },
      });
    },
    FailedHeldReview: ($, { nonce, message }) =>
      nonce !== $.model.nonce || $.model.review === null
        ? $.model
        : $.set({ ...$.model, review: { _tag: "Unreadable", message } }),
    ToggledIncludeTests: ($, { include }) =>
      $.model.review?._tag !== "Ready"
        ? $.model
        : $.set({
            ...$.model,
            review: { ...$.model.review, includeTests: include },
          }),
    CancelledReview: ($) => $.set({ ...$.model, review: null }),
    ConfirmedCheckHeld: ($, { nonce }) => {
      const review = $.model.review;
      if ($.model.running || nonce !== $.model.nonce) return $.model;
      if (review?._tag !== "Ready") return $.model;
      const decided = scopeOf(
        review,
        $.props.recipients,
        $.props.routingVersion,
      );
      // Nothing to send, or destinations unread or changed: no send.
      if (decided._tag !== "Confirmable") return $.model;
      return $.set({
        ...$.model,
        running: true,
        before: undefined,
        scope: decided.scope,
        tally: CheckAgain.empty,
        error: null,
        review: null,
      }).run(
        CheckHeldBatch.make({
          environmentId: $.props.environmentId,
          source: $.props.source,
          scope: decided.scope,
          pushed: $.props.pushed,
        }),
      );
    },
    SucceededCheckHeldBatch: ($, { checked, next }) => {
      const tally = CheckAgain.add($.model.tally ?? CheckAgain.empty, checked);
      const from = CheckAgain.nextFrom($.model.before, { checked, next });
      const scope = $.model.scope;
      return from === null || scope === null
        ? $.set({ ...$.model, running: false, tally, error: null })
        : $.set({
            ...$.model,
            running: true,
            before: from,
            tally,
            error: null,
          }).run(
            CheckHeldBatch.make({
              environmentId: $.props.environmentId,
              source: $.props.source,
              before: from,
              scope,
              pushed: $.props.pushed,
            }),
          );
    },
    FailedCheckHeldBatch: ($, { message }) =>
      $.set({ ...$.model, running: false, error: message }),
  },
  view: (h, model) => {
    const { environmentId, source, sender, held, tests, recipients } = h.props;
    const said =
      model.tally === null || model.running
        ? null
        : CheckAgain.summary(model.tally, source);
    // Drawn whether or not anything is held, so what the last run did
    // stays on screen once the count it read falls to none; with nothing
    // held and nothing done it is empty, and takes no room.
    const offered =
      model.running || (h.props.offered && (held !== "0" || tests));
    const empty =
      !offered &&
      said === null &&
      model.error === null &&
      model.review === null;
    const review = model.review;

    const requestsHref = href(
      AppRoute.Requests({ params: { environmentId }, search: { source } }),
    );

    // What the review says, once read: the scope, the count, the test
    // events and whether they are in it, and where a release goes.
    const ready = (
      parts: AlertDialogParts,
      ready: Extract<Review, { _tag: "Ready" }>,
    ) => {
      const decided = scopeOf(ready, recipients, h.props.routingVersion);
      const chosen = chosenCount(ready);
      const goes = ready.recipients.map(recipientName);
      return [
        AlertDialogHeader(h).children(
          AlertDialogTitle(h, parts).children(
            chosen.count === 0
              ? ready.tests.count > 0
                ? "Include test events to check them again"
                : "Nothing to check again"
              : `Check ${webhooksWord(chosen.count, chosen.more)} again?`,
          ),
          AlertDialogDescription(h, parts)
            .attr("data-slot", "check-held-effect")
            .children(
              goes.length === 0
                ? `Each that passes is verified and sent nowhere: no connection sends ${source}.`
                : `Each that passes queues deliveries to the handlers below. Those that fail stay held.`,
            ),
        ),
        h.dl
          .attr("data-slot", "check-held-scope")
          .class(cn("mt-4 flex flex-col gap-2 text-sm"))
          .children(
            row(
              h,
              `From ${sender}`,
              h.dd
                .class(cn("m-0 tabular-nums"))
                .children(
                  `${Format.count(ready.sender.count)}${ready.sender.more ? "+" : ""}`,
                ),
            ),
            ready.tests.count > 0 &&
              row(
                h,
                "Test events",
                h.dd.class(cn("m-0")).children(
                  h.label
                    .class(cn("inline-flex cursor-pointer items-center gap-2"))
                    .children(
                      h.input
                        .attrs({
                          type: "checkbox",
                          name: "include-tests",
                          "data-slot": "include-tests",
                        })
                        .checked(ready.includeTests)
                        .on("change", ({ checked }) =>
                          CheckHeldSectionMessage.ToggledIncludeTests({
                            include: checked,
                          }),
                        ),
                      `Include ${Format.count(ready.tests.count)}${ready.tests.more ? "+" : ""}`,
                    ),
                ),
              ),
            row(
              h,
              "Sends to",
              h.dd
                .attr("data-slot", "check-held-recipients")
                .class(cn("m-0 min-w-0 text-right font-medium wrap-anywhere"))
                .children(goes.length === 0 ? "Nowhere" : goes.join(", ")),
            ),
          ),
        ready.includeTests &&
          ready.tests.count > 0 &&
          Hint(h, { class: cn("mt-2") }).children(
            "Test events reach your app marked x-durablehooks-test: true",
          ),
        decided._tag === "Changed" &&
          Hint(h, { tone: "destructive", class: cn("mt-3") })
            .attrs({ role: "alert", "data-slot": "check-held-changed" })
            .children("Where these go changed. Review again."),
        decided._tag === "Unknown" &&
          Hint(h, { tone: "destructive", class: cn("mt-3") })
            .attr("role", "alert")
            .children(
              "Where these go couldn't be read. Reload, then try again.",
            ),
        decided._tag === "Empty" &&
          ready.sender.count === 0 &&
          ready.tests.count > 0 &&
          !ready.includeTests &&
          Hint(h, { class: cn("mt-3") }).children(
            `None from ${sender} is held. Include the test events to check them.`,
          ),
        AlertDialogFooter(h, { class: cn("mt-5") }).children(
          cancel(parts),
          decided._tag === "Changed"
            ? Button(h, {
                onPress: CheckHeldSectionMessage.ClickedCheckHeld(),
              }).children("Review again")
            : Button(h, {
                props: { disabled: decided._tag !== "Confirmable" },
                onPress: CheckHeldSectionMessage.ConfirmedCheckHeld({
                  nonce: model.nonce,
                }),
              })
                .attr("data-slot", "confirm-check-held")
                .children("Check again"),
        ),
      ];
    };

    // Focus starts on the answer that sends nothing.
    const cancel = (parts: AlertDialogParts) =>
      parts
        .initialFocus(
          parts.close(
            h.button
              .attrs({ type: "button", "data-slot": "cancel-check-held" })
              .class(buttonVariants({ variant: "outline" })),
          ),
        )
        .children("Cancel");

    const body = (parts: AlertDialogParts, current: Review) => {
      switch (current._tag) {
        case "Reading":
          return [
            AlertDialogHeader(h).children(
              AlertDialogTitle(h, parts).children("Check held webhooks again?"),
              AlertDialogDescription(h, parts)
                .attr("role", "status")
                .children("Reading what is held…"),
            ),
            AlertDialogFooter(h, { class: cn("mt-5") }).children(cancel(parts)),
          ];
        case "Unreadable":
          return [
            AlertDialogHeader(h).children(
              AlertDialogTitle(h, parts).children("Check held webhooks again?"),
              AlertDialogDescription(h, parts)
                .attr("role", "alert")
                .children(current.message),
            ),
            AlertDialogFooter(h, { class: cn("mt-5") }).children(
              cancel(parts),
              Button(h, {
                onPress: CheckHeldSectionMessage.ClickedCheckHeld(),
              }).children("Try again"),
            ),
          ];
        case "Ready":
          return ready(parts, current);
      }
    };

    const content = [
      offered &&
        h.div.class(cn("flex flex-wrap items-center gap-2")).children(
          Button(h, {
            loading: model.running,
            onPress: CheckHeldSectionMessage.ClickedCheckHeld(),
          })
            .attr("aria-haspopup", "dialog")
            .children(
              model.running
                ? `Checking… ${model.tally?.checked ?? 0} so far`
                : held !== "0"
                  ? `Check ${held} again`
                  : "Check test events again",
            ),
          InfoTip(h, {
            key: "how",
            props: {
              text: "Checked with the secret in force now, against when each arrived. You review where those that pass go before anything is sent",
              label: "How they are checked",
            },
          }),
        ),
      said !== null &&
        Banner(h, {
          variant: said.tone === "default" ? "default" : said.tone,
          class: cn("mt-3 mb-0 items-start", !offered && "mt-0"),
        })
          .attrs({ role: "status", "data-slot": "checked-held" })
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
            model.tally !== null &&
              model.tally.queued > 0 &&
              TextLink(h, { href: requestsHref, class: cn("text-xs") })
                .attr("data-slot", "checked-held-requests")
                .children("See requests"),
          ),
      model.error !== null &&
        Hint(h, { tone: "destructive", class: cn("mt-2") })
          .attr("role", "alert")
          .children(model.error),
      AlertDialog(h, {
        props: { open: review !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          // Escape, or Cancel: nothing is sent.
          RequestedClose: () => CheckHeldSectionMessage.CancelledReview(),
          Settled: () => undefined,
        },
        view: (alertDialog) =>
          h.div.children(
            alertDialog.portal(h.div)?.children(
              AlertDialogBackdrop(h, alertDialog, {
                class: cn("data-[ending-style]:transition-none"),
              }),
              AlertDialogViewport(h, alertDialog, {
                class: cn("grid-rows-1 grid-cols-1"),
              }).children(
                AlertDialogPopup(h, alertDialog, {
                  class: cn(
                    "min-h-0 min-w-0 overflow-y-auto overscroll-contain wrap-anywhere data-[ending-style]:transition-none",
                  ),
                })
                  .attr("data-slot", "check-held-review")
                  .children(review === null ? [] : body(alertDialog, review)),
              ),
            ),
          ),
      }),
    ];

    return h.div
      .attr("data-slot", empty ? undefined : "check-held")
      .class(
        cn(
          !empty &&
            (h.props.framed
              ? "rounded-lg border bg-card px-4 py-3.5"
              : "border-b px-4 py-3.5"),
        ),
      )
      .children(content);
  },
});

export const CheckHeldSection = CheckHeldSectionNoDeps.pipe(
  Component.provide([CheckHeldBatch.layer, ReviewHeld.layer]),
);
