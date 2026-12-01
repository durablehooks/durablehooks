/**
 * Retries and replays, where a person sees them: a delivery waiting for a
 * retry, the attempts that led to it and the one to come, replaying a
 * request or one delivery from the request screen, replaying the failed
 * ones in bulk from the Deliveries screen, and the destinations that are
 * failing on the overview.
 */
import { describe, expect } from "bun:test";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { it } from "@durablehooks/testing/it";
import { Component, Query } from "@effect/ui";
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
import { GetRequestDeliveries } from "../../src/app/queries/GetRequest.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  activity,
  answered,
  attempt,
  delivery,
  deliveryId,
  environmentId,
  now,
  requestId,
  retrying,
  routing,
  sources,
} from "./fixtures.ts";
import { chip, choicesOf } from "../ui/chips.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";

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
    local: false,
    freshness: "polling" as const,
    layout: "page" as const,
  };

  it.effect(
    "a delivery waiting for a retry says when, and its timeline ends with the attempt to come",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", received()).loaded("deliveries", [retrying(1)]);

        s.expect(Locator.text("Retrying")).toExist();
        s.expect(Locator.text("next attempt in 4 min")).toHaveAttribute(
          "title",
          "27 Nov, 12:04:00 UTC",
        );
        // The first failed and was followed a minute after it ended; the
        // second is the last so far, and says only what came back.
        s.expect(
          Locator.text("Service Unavailable · tried again after 1 min"),
        ).toExist();
        s.expect(Locator.text("Service Unavailable")).toExist();
        s.expect(Locator.text("Attempt 3")).toExist();
        s.expect(Locator.text("in 4 min")).toExist();
        s.expect(Locator.text("12:04:00")).toHaveAttribute(
          "title",
          "27 Nov, 12:04:00 UTC",
        );
        // Every attempt went where the delivery goes now: no URL repeated.
        s.expect(Locator.text("Sent to")).toBeAbsent();
      }),
  );

  it.effect(
    "a settled delivery says how many attempts it took, and a replayed one that is owed says it is due",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        const failed = new DeliveryDetail({
          delivery: delivery(1, { attemptCount: 3, responseStatus: 503 }),
          attempts: [1, 2, 3].map((number) =>
            attempt(1, number, {
              startedAt: DateTime.makeUnsafe(`2026-11-27T11:5${number}:00Z`),
              durationMillis: 0,
            }),
          ),
        });
        const delivered = new DeliveryDetail({
          delivery: delivery(2, {
            destination: "billing-api",
            status: "delivered",
            attemptCount: 2,
            responseStatus: 200,
          }),
          attempts: [
            attempt(2, 1),
            attempt(2, 2, {
              startedAt: DateTime.makeUnsafe("2026-11-27T11:54:30Z"),
              outcome: answered(200),
            }),
          ],
        });
        const replayed = new DeliveryDetail({
          delivery: delivery(3, {
            destination: "audit",
            status: "pending",
            completedAt: null,
            attemptCount: 1,
            readyAt: now,
          }),
          attempts: [attempt(3, 1)],
        });
        s.loaded("request", received()).loaded("deliveries", [
          failed,
          delivered,
          replayed,
        ]);

        s.expect(Locator.text("Failed after 3 attempts")).toExist();
        s.expect(Locator.text("Delivered on attempt 2")).toExist();
        s.expect(Locator.text("Pending")).toExist();
        s.expect(Locator.text("due now")).toExist();
        s.expect(
          Locator.text("Service Unavailable · tried again after 1 min"),
        ).toHaveCount(2);
        s.expect(Locator.text("1 of 3 failed")).toExist();
      }),
  );

  it.effect(
    "an attempt that went somewhere else than the delivery goes now shows where",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        const moved = retrying(1);
        s.loaded("request", received()).loaded("deliveries", [
          new DeliveryDetail({
            delivery: moved.delivery,
            attempts: [
              attempt(1, 1, { url: "https://old.acme.test/hooks" }),
              ...moved.attempts.slice(1),
            ],
          }),
        ]);

        s.expect(Locator.text("Sent to https://old.acme.test/hooks")).toExist();
        s.expect(Locator.text("Sent to")).toHaveCount(1);
      }),
  );

  it.effect(
    "replays the request, busy while it runs, and says so when routing sends it nowhere",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props);
        story.loaded("request", received()).loaded("deliveries", []);
        story
          .send(RequestPageMessage.ClickedReplayRequest())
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
        s.loaded("request", received()).loaded("deliveries", []);
        const replay = HtmlLocator.role("button", {
          name: "Replay this request",
        });
        s.click(replay).expectExact(ReplayRequest);
        s.expect(replay).toHaveAttribute("data-loading");
        s.expect(replay).toHaveText("Replaying…");
        s.resolve(
          ReplayRequest,
          RequestPageMessage.SucceededReplayRequest({ replayed: 0 }),
        );
        s.expect(replay).toHaveAttribute("data-loading", false);
        s.expect(HtmlLocator.role("status")).toHaveText(
          'Nothing replayed: routing sends "clerk" nowhere. Connect it to a destination, then replay it again.',
        );

        // Asked again, the note goes until the answer says otherwise.
        s.click(replay);
        s.expect(HtmlLocator.role("status")).toBeAbsent();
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
    "a replay while polling reads this request's page and the lists, and one while Live reads nothing itself",
    () =>
      Effect.gen(function* () {
        const own = (n: number) => ({ environmentId, requestId: requestId(n) });
        const list = { environmentId, status: "failed", since: "all" } as const;

        const polling = yield* Story.make(RequestPageNoDeps, props);
        polling.loaded("request", received()).loaded("deliveries", []);
        polling
          .send(RequestPageMessage.ClickedReplayRequest())
          .expectExact(ReplayRequest);
        const asked = polling.pending[0]!.command;
        expect(
          Query.invalidatesEntry(asked, GetRequestDeliveries, own(1)),
        ).toBe(true);
        // Another request's page is not this one's business.
        expect(
          Query.invalidatesEntry(asked, GetRequestDeliveries, own(2)),
        ).toBe(false);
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
        live.loaded("request", received()).loaded("deliveries", []);
        live
          .send(RequestPageMessage.ClickedReplayRequest())
          .expectExact(ReplayRequest);
        const pushed = live.pending[0]!.command;
        expect(pushed.args).toMatchObject({ pushed: true });
        expect(
          Query.invalidatesEntry(pushed, GetRequestDeliveries, own(1)),
        ).toBe(false);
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
      "has a bar with the identifier, its own page and a close, and its deliveries first",
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, panel);
          s.loaded("request", received()).loaded("deliveries", [retrying(1)]);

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
          s.expect(
            HtmlLocator.role("tab", { name: "Deliveries 1" }),
          ).toHaveAttribute("aria-selected", "true");
          s.expect(
            HtmlLocator.role("button", {
              name: "Replay the delivery to user-sync",
            }),
          ).toExist();
          s.expect(
            HtmlLocator.role("button", { name: "Replay this request" }),
          ).toExist();

          s.click(HtmlLocator.role("button", { name: "Close" })).emitted(
            RequestPageEvents.Closed(),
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
            story.loaded("request", received()).loaded("deliveries", []);
            story
              .send(RequestPageMessage.ClickedReplayRequest())
              .expectExact(ReplayRequest);
            const asked = story.pending[0]!.command;
            expect(asked.args).toMatchObject({
              pushed: freshness === "live",
            });
            expect(
              Query.invalidatesEntry(asked, GetRequestDeliveries, own(1)),
            ).toBe(freshness === "polling");
            expect(
              Query.invalidatesEntry(asked, GetRequestDeliveries, own(2)),
            ).toBe(false);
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
    "replays one delivery from its card, and only that card is busy or shows its failure",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", received()).loaded("deliveries", [
          retrying(1),
          new DeliveryDetail({
            delivery: delivery(2, {
              destination: "audit",
              status: "delivered",
              responseStatus: 200,
            }),
            attempts: [attempt(2, 1, { outcome: answered(200) })],
          }),
        ]);
        const toUserSync = HtmlLocator.role("button", {
          name: "Replay the delivery to user-sync",
        });
        const toAudit = HtmlLocator.role("button", {
          name: "Replay the delivery to audit",
        });

        s.click(toUserSync).expectExact(ReplayDelivery);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: false,
          deliveryId: deliveryId(1),
        });
        s.expect(toUserSync).toHaveAttribute("data-loading");
        s.expect(toAudit).toHaveAttribute("data-loading", false);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.FailedReplayDelivery({
            deliveryId: deliveryId(1),
            message: "This does not exist in this environment.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "This does not exist in this environment.",
        );

        // A replay that succeeds says nothing of its own: the deliveries,
        // read again, show it pending.
        s.click(toAudit).expectExact(ReplayDelivery);
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
        s.resolve(ReplayDelivery, Component.noop);
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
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
  const open = () =>
    Effect.tap(
      HtmlScene.make(DeliveriesPageNoDeps, {
        route,
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        local: false,
        freshness: "live",
      }),
      (s) =>
        Effect.sync(() => {
          s.loaded("routing", routing())
            .loaded("pending", counted(0))
            .loaded("page", { items: [retrying(3).delivery], next: null });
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
        ]);

        s.loaded("failed", counted(3)).loaded("pending", counted(12));
        expect(choicesOf(chip(s, "status"))).toEqual([
          "All",
          "Failed 3",
          "Pending 12",
          "Delivered",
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
          Locator.text("created in the last 24 hours, as another attempt"),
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
          local: false,
          freshness: "live",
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
    }).pipe(
      Effect.tap((s) =>
        Effect.sync(() =>
          s.loaded("sources", sources()).loaded("routing", routing()),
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
        s.expect(Locator.text("14 retrying")).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "crm-import" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?destination=crm-import`,
        );
      }),
  );

  it.effect(
    "with nothing failed or waiting, the Failed tile says what was retried",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", activity({ failed: 0, retried: 1 }));

        s.expect(Locator.text("1 attempt retried")).toExist();
      }),
  );
});
