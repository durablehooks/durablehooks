/**
 * Retries and replays, where a person sees them: a delivery waiting for a
 * retry, the attempts that led to it and the one to come, replaying a
 * request or one delivery from the request screen, replaying the failed
 * ones in bulk from the Deliveries screen, and the destinations that are
 * failing on the overview.
 */
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { describe, expect } from "bun:test";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { it } from "@durablehooks/testing/it";
import { Component, Query, Router } from "@effect/ui";
import { Dialog, DialogEvents } from "@effect/ui-kit";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import {
  DeliveriesPageMessage,
  DeliveriesPageNoDeps,
  ReplayFailed,
  replayEveryBatch,
} from "../../src/app/pages/deliveries/DeliveriesPage.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import {
  ReplayDelivery,
  ReplayRequest,
  RequestPageEvents,
  RequestPageMessage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import { CountDeliveries } from "../../src/app/queries/CountDeliveries.ts";
import { GetTimeline } from "../../src/app/queries/GetTimeline.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  noAlerts,
  activity,
  delivery,
  deliveryId,
  environmentId,
  now,
  requestId,
  retrying,
  routing,
  sources,
  noIssues,
  receivedBefore,
  neverReceived,
} from "./fixtures.ts";
import { chip, choicesOf } from "../ui/chips.ts";
import {
  attemptId,
  billingAnswered,
  billingRetryAnswered,
  failedToBilling,
  retrying as retryingTimeline,
  retryingReplayed,
  unrouted,
} from "./timelines.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";

// A delivery waiting for a retry, its attempts and the one to come, and
// replaying one delivery, are on the request's timeline now
// (`RequestTimeline.test.ts`).
describe("RequestPage", () => {
  const received = (source: string | null = "clerk") =>
    new RequestDetail({
      id: requestId(1),
      environmentId,
      receivedAt: DateTime.makeUnsafe("2026-11-27T11:54:00Z"),
      method: "POST",
      path: "/clerk",
      query: "",
      source,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode("{}"),
    });
  const props = {
    route: AppRoute.Request({
      params: { ...params, requestId: requestId(1) },
    }),
    now,
    ingest,
    environment: "production",
    local: false,
    freshness: "polling" as const,
    layout: "page" as const,
    workspaceId: null,
  };

  it.effect(
    "replays the request, busy while it runs, and says so when routing sends it nowhere",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props);
        story.loaded("request", received()).loaded("timeline", unrouted());
        story
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectExact(ReplayRequest);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: false,
        });
        story.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 0 }),
        );
        expect(story.model.replayedNowhere).toBe(true);

        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", received()).loaded("timeline", unrouted());
        const replay = HtmlLocator.role("button", {
          name: "Replay request to all its destinations",
        });
        const confirm = Locator.inside(
          HtmlLocator.role("alertdialog"),
          HtmlLocator.role("button", { name: "Replay request" }),
        );
        s.click(replay).expectNone();
        s.click(confirm).expectExact(ReplayRequest);
        s.expect(replay).toHaveAttribute("data-loading");
        s.expect(replay).toHaveText("Replaying…");
        s.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 0 }),
        );
        s.expect(replay).toHaveAttribute("data-loading", false);
        s.expect(Locator.attr("data-slot", "replayed-nowhere")).toHaveText(
          "Nothing replayed: no connection for clerk.",
        );

        // Asked again, the note goes until the answer says otherwise.
        s.click(replay);
        // Only once it is confirmed: asked, the note stays.
        s.expect(Locator.attr("data-slot", "replayed-nowhere")).toExist();
        s.click(confirm);
        s.expect(Locator.attr("data-slot", "replayed-nowhere")).toBeAbsent();
        s.resolve(
          ReplayRequest,
          RequestPageMessage.FailedReplayRequest({
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "Durablehooks could not be reached. Try again.",
        );
      }),
  );

  it.effect(
    "asks before replaying the whole request, since it sends again to every destination routing names now, and sends it once",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props);
        story
          .loaded("request", received("stripe"))
          .loaded("timeline", failedToBilling())
          .keepPending("attempt");

        // Asked, nothing is sent; cancelled, nothing is, and a confirm
        // after the question has gone sends nothing either.
        story.send(RequestPageMessage.ClickedReplayRequest()).expectNone();
        story.send(RequestPageMessage.DismissedReplayRequest()).expectNone();
        story.send(RequestPageMessage.ConfirmedReplayRequest()).expectNone();

        // Confirmed, it is sent once: a second confirm, or Replay request
        // pressed again while the first is on its way, sends no other.
        story
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectExact(ReplayRequest)
          .keepPending(ReplayRequest);
        story
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest());
        expect(story.pending).toHaveLength(1);
        story.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 2 }),
        );
        // Answered, it can be asked for again.
        story
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectExact(ReplayRequest);
        story.resolve(
          ReplayRequest,
          RequestPageMessage.FailedReplayRequest({ message: "No." }),
        );

        // Back to the page restores its Model with no question open, so
        // the dialog is not asked again, nor anything sent from it.
        story.send(RequestPageMessage.ClickedReplayRequest());
        expect(story.model.replayAsked).toBe(requestId(1));
        const restore = RequestPageNoDeps.definition.restore;
        if (typeof restore !== "function") {
          throw new Error("RequestPage saves its Model for Back");
        }
        expect(
          restore({ ...story.model, replayingRequest: true }, props),
        ).toMatchObject({
          replayAsked: null,
          replayingRequest: false,
          cancelling: null,
        });
        story.send(RequestPageMessage.DismissedReplayRequest());

        // Asked of one request, a confirm once another is shown replays
        // neither.
        story.send(RequestPageMessage.ClickedReplayRequest());
        story.props({
          ...props,
          route: AppRoute.Request({
            params: { ...params, requestId: requestId(2) },
          }),
        });
        story
          .keepPending("request")
          .keepPending("timeline")
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectNone();
        expect(story.model.replayAsked).toBe(null);

        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", received("stripe"))
          .loaded("timeline", failedToBilling())
          .keepPending("attempt");
        const replay = HtmlLocator.role("button", {
          name: "Replay request to all its destinations",
        });
        const dialog = HtmlLocator.role("alertdialog");
        s.expect(dialog).toBeAbsent();
        s.click(replay).expectNone();
        s.expect(dialog).toExist();
        // Where it goes: this environment, by routing as it is now.
        s.expect(
          Locator.inside(
            dialog,
            Locator.text("Replay this request in production?"),
          ),
        ).toExist();
        // What it does: handlers that succeeded run again. Never a count
        // or a name of the destinations shown, which routing may no longer
        // send to; and a failed delivery's own replay, which sends nothing
        // again to api-prod.
        s.expect(
          Locator.inside(
            dialog,
            Locator.text(
              "Sent now to every destination routing sends stripe to, which may differ from those shown. Handlers that already succeeded run again.",
            ),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            dialog,
            Locator.text(
              "To retry only a failed delivery, use Replay delivery on its attempt.",
            ),
          ),
        ).toExist();
        for (const destination of ["billing", "api-prod"]) {
          s.expect(
            Locator.inside(dialog, Locator.text(destination)),
          ).toBeAbsent();
        }
        // Cancel, Escape or the close: the dialog asks to close.
        s.expect(
          Locator.inside(
            dialog,
            HtmlLocator.role("button", { name: "Cancel" }),
          ),
        ).toExist();
        s.childEmit(
          Dialog,
          "replay-request",
          DialogEvents.RequestedClose({ reason: "close-press" }),
        ).expectNone();
        s.expect(dialog).toBeAbsent();

        s.click(replay).expectNone();
        s.click(
          Locator.inside(
            dialog,
            HtmlLocator.role("button", { name: "Replay request" }),
          ),
        ).expectExact(ReplayRequest);
        s.keepPending(ReplayRequest);
        s.expect(dialog).toBeAbsent();
        s.expect(replay).toHaveAttribute("data-loading");
        // Pressed again while on its way, it asks nothing and sends nothing.
        s.click(replay).expectIgnored();
        expect(s.pending).toHaveLength(1);
        s.expect(dialog).toBeAbsent();
        s.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 2 }),
        );
      }),
  );

  it.effect(
    "a replay while polling reads this request's timeline and the lists, and one while Live reads nothing itself",
    () =>
      Effect.gen(function* () {
        const own = (n: number) => ({ environmentId, requestId: requestId(n) });
        const list = { environmentId, status: "failed", since: "all" } as const;

        const polling = yield* Story.make(RequestPageNoDeps, props);
        polling.loaded("request", received()).loaded("timeline", unrouted());
        polling
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectExact(ReplayRequest);
        const asked = polling.pending[0]!.command;
        expect(Query.invalidatesEntry(asked, GetTimeline, own(1))).toBe(true);
        // Another request's page is not this one's business.
        expect(Query.invalidatesEntry(asked, GetTimeline, own(2))).toBe(false);
        expect(Query.invalidatesEntry(asked, CountDeliveries, list)).toBe(true);
        polling.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 1 }),
        );

        // Live, the replay's rows are pushed and read through the page's
        // watcher in turn: invalidating here would restart that read.
        const live = yield* Story.make(RequestPageNoDeps, {
          ...props,
          freshness: "live",
        });
        live.loaded("request", received()).loaded("timeline", unrouted());
        live
          .send(RequestPageMessage.ClickedReplayRequest())
          .send(RequestPageMessage.ConfirmedReplayRequest())
          .expectExact(ReplayRequest);
        const pushed = live.pending[0]!.command;
        expect(pushed.args).toMatchObject({ pushed: true });
        expect(Query.invalidatesEntry(pushed, GetTimeline, own(1))).toBe(false);
        expect(Query.invalidatesEntry(pushed, CountDeliveries, list)).toBe(
          false,
        );
        live.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 1 }),
        );
      }),
  );

  describe("in the panel beside a list", () => {
    const panel = { ...props, layout: "panel" as const };

    it.effect(
      "has a bar with the identifier, its own page and a close, and the same timeline",
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, panel);
          s.loaded("request", received())
            .loaded("timeline", retryingTimeline())
            .loaded("attempt", billingAnswered());

          s.expect(
            HtmlLocator.role("link", { name: "Open on its own page" }),
          ).toHaveAttribute(
            "href",
            `/env/${environmentId}/requests/${requestId(1)}`,
          );
          // The list's page has the heading; the panel's is a level under.
          s.expect(HtmlLocator.role("heading", { level: 1 })).toBeAbsent();
          s.expect(
            HtmlLocator.role("heading", { level: 2, name: "POST/clerk" }),
          ).toExist();
          s.expect(Locator.attr("data-slot", "timeline")).toExist();
          s.expect(Locator.attr("data-slot", "attempt")).toExist();
          // The two replays read apart on screen, not only to a reader of
          // their names: one delivery, or the whole request.
          s.expect(
            HtmlLocator.role("button", {
              name: "Replay delivery to billing",
            }),
          ).toHaveText("Replay delivery");
          s.expect(
            HtmlLocator.role("button", {
              name: "Replay request to all its destinations",
            }),
          ).toHaveText("Replay request");

          s.click(HtmlLocator.role("button", { name: "Close" })).emitted(
            RequestPageEvents.Closed(),
          );
        }),
    );

    it.effect(
      "is titled with the request's event type, its method and path said beneath",
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, panel);
          s.loaded(
            "request",
            new RequestDetail({ ...received(), eventType: "user.created" }),
          )
            .loaded("timeline", retryingTimeline())
            .loaded("attempt", billingAnswered());

          s.expect(
            HtmlLocator.role("heading", { level: 2, name: "user.created" }),
          ).toExist();
          s.expect(Locator.attr("data-slot", "facts")).toHaveText(
            /^POST \/clerk · /,
          );

          const page = yield* HtmlScene.make(RequestPageNoDeps, props);
          page
            .loaded(
              "request",
              new RequestDetail({ ...received(), eventType: "user.created" }),
            )
            .loaded("timeline", retryingTimeline())
            .loaded("attempt", billingAnswered());
          page
            .expect(
              HtmlLocator.role("heading", { level: 1, name: "user.created" }),
            )
            .toExist();
          page.expect(Locator.text("POST /clerk")).toExist();
        }),
    );

    it.effect(
      "keeps what is chosen on the timeline to itself, and its own page opens on it",
      () =>
        Effect.gen(function* () {
          const story = yield* Story.make(RequestPageNoDeps, panel);
          story
            .loaded("request", received())
            .loaded("timeline", retryingTimeline())
            .loaded("attempt", billingAnswered());
          // The list's address names the request only: nothing navigates.
          story
            .send(
              RequestPageMessage.ChoseAttempt({ attemptId: attemptId(1, 1) }),
            )
            .expectNone();
          expect(story.model.picked).toEqual({ attempt: attemptId(1, 1) });
          expect(
            story.queryInfo.find((query) => query.name === "attempt")?.args,
          ).toEqual({
            environmentId,
            deliveryId: deliveryId(1),
            attemptId: attemptId(1, 1),
          });
          story.loaded("attempt", billingAnswered());
          story
            .send(RequestPageMessage.ChoseStep({ step: "route" }))
            .expectNone();
          expect(story.model.picked).toEqual({ step: "route" });

          const s = yield* HtmlScene.make(RequestPageNoDeps, panel);
          s.loaded("request", received())
            .loaded("timeline", retryingTimeline())
            .loaded("attempt", billingAnswered());
          s.click(
            Locator.inside(
              Locator.attr("data-slot", "timeline-list"),
              HtmlLocator.role("button", { name: "Verify: Verified" }),
            ),
          ).expectNone();
          s.expect(
            HtmlLocator.role("link", { name: "Open on its own page" }),
          ).toHaveAttribute(
            "href",
            `/env/${environmentId}/requests/${requestId(1)}?step=verify`,
          );
        }),
    );

    it.effect(
      "its replay reads what the page's does, and nothing while Live",
      () =>
        Effect.gen(function* () {
          const own = (n: number) => ({
            environmentId,
            requestId: requestId(n),
          });
          const list = {
            environmentId,
            status: "failed",
            since: "all",
          } as const;
          for (const freshness of ["polling", "live"] as const) {
            const story = yield* Story.make(RequestPageNoDeps, {
              ...panel,
              freshness,
            });
            story.loaded("request", received()).loaded("timeline", unrouted());
            story
              .send(RequestPageMessage.ClickedReplayRequest())
              .send(RequestPageMessage.ConfirmedReplayRequest())
              .expectExact(ReplayRequest);
            const asked = story.pending[0]!.command;
            expect(asked.args).toMatchObject({
              pushed: freshness === "live",
            });
            expect(Query.invalidatesEntry(asked, GetTimeline, own(1))).toBe(
              freshness === "polling",
            );
            expect(Query.invalidatesEntry(asked, GetTimeline, own(2))).toBe(
              false,
            );
            expect(Query.invalidatesEntry(asked, CountDeliveries, list)).toBe(
              freshness === "polling",
            );
            story.resolve(
              ReplayRequest,
              RequestPageMessage.SucceededReplayRequest({ replayed: 1 }),
            );
          }
        }),
    );
  });

  it.effect(
    "replays one delivery to retry from its attempt at once, and that one says why it failed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", received())
          .loaded("timeline", retryingTimeline())
          .loaded("attempt", billingAnswered());
        const toBilling = HtmlLocator.role("button", {
          name: "Replay delivery to billing",
        });
        s.click(toBilling).expectExact(ReplayDelivery);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: false,
          deliveryId: deliveryId(2),
        });
        s.expect(toBilling).toHaveAttribute("data-loading");
        // A replay that succeeds says nothing of its own: the timeline,
        // read again, shows it, and its answer waits for that read.
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
        // Brought forward, its attempt may deliver it while a read still
        // says the retry: held until one shows that attempt.
        s.loaded("timeline", retryingTimeline());
        s.expect(toBilling).toHaveAttribute("data-loading");
        s.loaded("timeline", retryingReplayed(503)).loaded(
          "attempt",
          billingRetryAnswered(503),
        );
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
        s.expect(toBilling).toHaveAttribute("data-loading", false);
      }),
  );

  it.effect(
    "replaying one already delivered asks first, naming the environment and the destination",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, {
          ...props,
          route: AppRoute.Request({
            params: { ...params, requestId: requestId(1) },
            search: { attempt: attemptId(1, 1) },
          }),
        });
        s.loaded("request", received())
          .loaded("timeline", retryingTimeline())
          .loaded("attempt", billingAnswered());
        const toApi = HtmlLocator.role("button", {
          name: "Replay delivery to api-prod",
        });
        s.click(toApi).expectNone();
        s.expect(
          Locator.text("Replay the delivery to api-prod in production?"),
        ).toExist();
        s.click(
          Locator.inside(
            HtmlLocator.role("alertdialog"),
            HtmlLocator.role("button", { name: "Replay delivery" }),
          ),
        ).expectExact(ReplayDelivery, Router.PatchSearch);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: false,
          deliveryId: deliveryId(1),
        });
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();
        s.expect(toApi).toHaveAttribute("data-loading");
        s.resolve(Router.PatchSearch, "navigated");
        s.resolve(ReplayDelivery, Component.noop);
        s.loaded("timeline", retryingTimeline());
      }),
  );
});

describe("DeliveriesPage", () => {
  const route = AppRoute.Deliveries({
    params,
    search: { destination: "billing", since: "24h" },
  });
  /** How many deliveries a count found: `count`, and maybe more. */
  const counted = (count: number, more = false) => ({ count, more });
  /** Failed deliveries to billing, as many as `count`. */
  const failedPage = (count: number) => ({
    items: Array.from({ length: count }, (_, index) =>
      delivery(1, {
        id: DeliveryId.make(
          `dlv_01M8E3EC4TV8ZV9Y0EM9DK4${String(index).padStart(3, "0")}`,
        ),
        destination: "billing",
      }),
    ),
    next: null,
  });
  const open = (selected = route) =>
    Effect.tap(
      HtmlScene.make(DeliveriesPageNoDeps, {
        route: selected,
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        environment: "production",
        local: false,
        freshness: "live",
        workspaceId: null,
      }),
      (s) =>
        Effect.sync(() => {
          s.loaded("routing", routing())
            .loaded("pending", counted(0))
            .loaded("page", { items: [retrying(3).delivery], next: null });
        }),
    );

  it.effect(
    "empty outgoing deliveries lead to subscribers, with a way back to outgoing events",
    () =>
      Effect.gen(function* () {
        const s = yield* open(
          AppRoute.Deliveries({ params, search: { direction: "outgoing" } }),
        );
        s.loaded("failed", counted(0));
        s.loaded("page", { items: [], next: null });
        s.expect(
          HtmlLocator.role("link", { name: "Set up subscribers" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/connections?section=subscribers`,
        );
        s.expect(HtmlLocator.role("link", { name: "Events" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?origin=outgoing`,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Get started" }),
        ).toBeAbsent();
      }),
  );
  it.effect("a row waiting for a retry says so, and when", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("failed", counted(0));

      s.expect(
        HtmlLocator.role("link", { name: "retrying delivery to user-sync" }),
      ).toExist();
      s.expect(Locator.text("Retrying")).toExist();
      s.expect(Locator.text("in 4 min")).toHaveAttribute(
        "title",
        "27 Nov, 12:04:00 UTC",
      );
      s.expect(Locator.text("503")).toExist();
      // Its attempts so far.
      s.expect(Locator.text("2", { exact: true })).toExist();
    }),
  );

  it.effect(
    "offers to replay the failed ones it names, as many as it knows of",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("failed", counted(0));
        s.expect(HtmlLocator.role("button", { name: /^Replay/ })).toBeAbsent();

        s.loaded("failed", counted(37));
        s.expect(
          HtmlLocator.role("button", { name: "Replay 37 failed" }),
        ).toExist();

        // Past the count's cap, it does not claim a number it does not know.
        s.loaded("failed", counted(100, true));
        s.expect(
          HtmlLocator.role("button", { name: "Replay 100+ failed" }),
        ).toExist();
        s.click(HtmlLocator.role("button", { name: "Replay 100+ failed" }));
        s.expect(
          Locator.text("Replay every failed delivery to billing?"),
        ).toExist();
        s.expect(Locator.text("More than 100 match")).toExist();
        s.expect(HtmlLocator.role("button", { name: "Replay all" })).toExist();
      }),
  );

  it.effect(
    "the counts beside Failed and Pending are of what is in that state now, under the screen's narrowing",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("failed", counted(0)).loaded("pending", counted(0));
        // The state chip's choices carry them; nothing is counted at zero.
        expect(choicesOf(chip(s, "status"))).toEqual([
          "All",
          "Failed",
          "Pending",
          "Delivered",
          "Cancelled",
        ]);

        s.loaded("failed", counted(3)).loaded("pending", counted(12));
        expect(choicesOf(chip(s, "status"))).toEqual([
          "All",
          "Failed 3",
          "Pending 12",
          "Delivered",
          "Cancelled",
        ]);
        // The button's number is the same count's.
        s.expect(
          HtmlLocator.role("button", { name: "Replay 3 failed" }),
        ).toExist();

        s.loaded("failed", counted(100, true)).loaded(
          "pending",
          counted(100, true),
        );
        expect(choicesOf(chip(s, "status"))).toEqual([
          "All",
          "Failed 100+",
          "Pending 100+",
          "Delivered",
          "Cancelled",
        ]);
      }),
  );

  it.effect(
    "asks how many and where before it replays, then says how many it replayed",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("failed", counted(2));
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

        s.click(
          HtmlLocator.role("button", { name: "Replay 2 failed" }),
        ).expectNone();
        s.expect(
          Locator.text("Replay 2 failed deliveries to billing?"),
        ).toExist();
        s.expect(
          Locator.text("Created in the last 24 hours. Each is sent again now"),
        ).toExist();

        s.click(HtmlLocator.role("button", { name: "Replay 2" })).expectExact(
          ReplayFailed,
        );
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          destination: "billing",
          since: "24h",
          pushed: true,
        });
        // Live, the replays are pushed and read through the page's watcher,
        // one read at a time: the command itself restarts no read.
        expect(
          Query.invalidatesEntry(s.pending[0]!.command, CountDeliveries, {
            environmentId,
            status: "failed",
            since: "all",
          }),
        ).toBe(false);
        s.expect(
          HtmlLocator.role("button", { name: "Replaying…" }),
        ).toHaveAttribute("data-loading");
        s.resolve(
          ReplayFailed,
          DeliveriesPageMessage.SucceededReplayFailed({ replayed: 2 }),
        );
        s.expect(HtmlLocator.role("status")).toHaveText(
          "Replayed 2 failed deliveries.",
        );
      }),
  );

  it.effect(
    "a bulk replay cancelled asks for nothing, and one cut short says how far it got",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(DeliveriesPageNoDeps, {
          route,
          now,
          ingest: "https://in.acme.test/in/k3v8q2x9",
          environment: "production",
          local: false,
          freshness: "live",
          workspaceId: null,
        });
        story
          .loaded("routing", routing())
          .loaded("pending", counted(0))
          .loaded("page", failedPage(2))
          .loaded("failed", counted(2));
        story.send(DeliveriesPageMessage.ClickedReplayFailed());
        expect(story.model.confirming).toBe(true);
        story.send(DeliveriesPageMessage.CancelledReplayFailed());
        expect(story.model.confirming).toBe(false);
        // Confirming after the dialog has gone does nothing.
        story.send(DeliveriesPageMessage.ClickedConfirmReplayFailed());
        story.expectNone();

        story
          .send(DeliveriesPageMessage.ClickedReplayFailed())
          .send(DeliveriesPageMessage.ClickedConfirmReplayFailed())
          .expectExact(ReplayFailed);
        expect(story.model.confirming).toBe(false);
        story.resolve(
          ReplayFailed,
          DeliveriesPageMessage.FailedReplayFailed({
            replayed: 100,
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
        expect(story.model.outcome).toEqual({
          replayed: 100,
          error: "Durablehooks could not be reached. Try again.",
        });

        const s = yield* open();
        s.loaded("failed", counted(2));
        s.click(HtmlLocator.role("button", { name: "Replay 2 failed" }));
        s.click(HtmlLocator.role("button", { name: "Replay 2" }));
        s.resolve(
          ReplayFailed,
          DeliveriesPageMessage.FailedReplayFailed({
            replayed: 100,
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "Replayed 100, then stopped: Durablehooks could not be reached. Try again.",
        );
      }),
  );

  it.effect("replays batch after batch, each from where the last ended", () =>
    Effect.gen(function* () {
      const asked: Array<string | undefined> = [];
      const batches = [
        { replayed: [deliveryId(9), deliveryId(8)], next: deliveryId(8) },
        { replayed: [deliveryId(7)], next: null },
      ];
      const replayed = yield* replayEveryBatch((before) =>
        Effect.sync(() => {
          asked.push(before);
          return batches[asked.length - 1] ?? { replayed: [], next: null };
        }),
      );
      expect(replayed).toBe(3);
      expect(asked).toEqual([undefined, deliveryId(8)]);

      // A batch that fails stops it, and says how many came before.
      let calls = 0;
      const stopped = yield* replayEveryBatch((before) => {
        calls += 1;
        return before === undefined
          ? Effect.succeed(batches[0] ?? { replayed: [], next: null })
          : Effect.fail("unreachable" as const);
      }).pipe(Effect.flip);
      expect(stopped).toEqual({ replayed: 2, error: "unreachable" });
      expect(calls).toBe(2);
    }),
  );
});

describe("OverviewPage", () => {
  const open = () =>
    HtmlScene.make(OverviewPageNoDeps, {
      route: AppRoute.Overview({ params }),
      now,
      ingest,
      freshness: "live",
      local: null,
      workspaceId: null,
    }).pipe(
      Effect.tap((s) =>
        Effect.sync(() =>
          s
            .loaded("sources", sources())
            .loaded("issues", noIssues)
            .loaded("routing", AppliedRouting.none)
            .loaded("newest", receivedBefore)
            .loaded("alerts", noAlerts),
        ),
      ),
    );

  it.effect(
    "a destination whose deliveries are retrying is never healthy: retrying after a success, failing after a failure",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const answered = (status: number) => ({
          at: DateTime.makeUnsafe("2026-11-27T11:55:00Z"),
          durationMillis: 40,
          outcome: "Responded" as const,
          status,
        });
        s.loaded(
          "activity",
          activity({
            failed: 0,
            retried: 14,
            pending: 14,
            destinations: [
              {
                destination: "user-sync",
                delivered: 1075,
                failed: 0,
                retried: 9,
                retrying: 9,
                nextAttemptAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
                lastAttempt: answered(200),
              },
              {
                destination: "crm-import",
                delivered: 0,
                failed: 0,
                retried: 5,
                retrying: 5,
                nextAttemptAt: DateTime.makeUnsafe("2026-11-27T12:30:00Z"),
                lastAttempt: answered(500),
              },
            ],
          }),
        );

        s.expect(Locator.attr("data-destination", "user-sync")).toHaveText(
          /Retrying.*Next try in 4 min/,
        );
        s.expect(Locator.attr("data-destination", "crm-import")).toHaveText(
          /Failing.*500.*Next try in 30 min.*0 of 5/,
        );
        // Only the failing one is a banner; the Failed tile says both wait.
        s.expect(Locator.attr("data-slot", "destination-alert")).toHaveText(
          /crm-import is failing/,
        );
        s.expect(
          Locator.inside(Locator.attr("data-slot", "stat"), Locator.text("14")),
        ).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "crm-import" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?destination=crm-import`,
        );
      }),
  );

  it.effect(
    "with nothing failed or waiting, the Failed tile is its 0 alone",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", activity({ failed: 0, retried: 1 }));

        // Attempts retried and since delivered are no figure's line: what
        // waits on a retry is ("N retrying"), and nothing does.
        s.expect(Locator.text("1 attempt retried")).toBeAbsent();
        s.expect(Locator.text("retrying", { exact: false })).toBeAbsent();
      }),
  );
});
