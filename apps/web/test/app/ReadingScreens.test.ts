/**
 * The screens that read an environment: Overview, Deliveries, one request,
 * and Connections. Each is given the result its queries would have had and
 * asked what it shows.
 */
import { describe, expect } from "bun:test";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { Attempt, Responded } from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Tabs, TabsEvents } from "@effect/ui-kit";
import { DateTime, Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import { responseText } from "../../src/app/components/Parts.ts";
import { ConnectionsPageNoDeps } from "../../src/app/pages/connections/ConnectionsPage.ts";
import { DeliveriesPageNoDeps } from "../../src/app/pages/deliveries/DeliveriesPage.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import { RequestPageNoDeps } from "../../src/app/pages/requests/RequestPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  activity,
  delivery,
  deliveryId,
  environmentId,
  now,
  requestId,
  routing,
  sources,
} from "./fixtures.ts";
import { chip, chipLabels, choicesOf } from "../ui/chips.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";
const bytes = (text: string) => new TextEncoder().encode(text);

describe("OverviewPage", () => {
  const open = () =>
    HtmlScene.make(OverviewPageNoDeps, {
      route: AppRoute.Overview({ params }),
      now,
      ingest,
      freshness: "live",
      local: null,
    }).pipe(
      Effect.tap((s) => Effect.sync(() => s.loaded("sources", sources()))),
    );

  it.effect("sums up the window: received, delivered, failed, response", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", activity()).loaded("failed", {
        items: [delivery(1)],
        next: null,
      });

      s.expect(Locator.text("12,482")).toExist();
      s.expect(Locator.text("+8.1% on the day before")).toExist();
      s.expect(Locator.text("99.7%")).toExist();
      s.expect(Locator.text("13,904 of 13,944 deliveries")).toExist();
      s.expect(Locator.text("across 2 destinations")).toExist();
      s.expect(Locator.text("142 ms")).toExist();
      s.expect(Locator.text("p95 611 ms")).toExist();
    }),
  );

  it.effect(
    "draws a bar for each step, as tall as its share of the tallest",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", activity()).loaded("failed", {
          items: [],
          next: null,
        });

        const bars = HtmlLocator.role("listitem");
        s.expect(bars).toHaveCount(2);
        s.expect(
          Locator.attr("aria-label", "11:00 UTC: 600 delivered, 14 failed"),
        ).toExist();
        // 614 is the tallest, so the axis ends at 1,000.
        s.expect(Locator.text("1.0k")).toExist();
      }),
  );

  it.effect("lists what failed, and each source's share delivered", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", activity()).loaded("failed", {
        items: [
          delivery(1),
          delivery(2, {
            destination: "crm-import",
            lastOutcome: "TimedOut",
            lastDurationMillis: 30_000,
            responseStatus: null,
          }),
        ],
        next: null,
      });

      s.expect(Locator.text("Internal Server Error")).toExist();
      s.expect(Locator.text("Timed out after 30.0 s")).toExist();
      s.expect(Locator.text("6m ago")).toHaveCount(2);
      s.expect(
        Locator.attr("href", `/env/${environmentId}/requests/${requestId(1)}`),
      ).toHaveText("user-sync");
      s.expect(Locator.text("96.7%")).toExist();
      s.expect(Locator.text("Not routed")).toExist();
      s.expect(HtmlLocator.role("link", { name: "stripe" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/requests?source=stripe`,
      );
    }),
  );

  it.effect("shows a new environment how to send its first webhook", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "activity",
        activity({
          received: 0,
          receivedBefore: 0,
          delivered: 0,
          failed: 0,
          pending: 0,
          responseMillis: null,
          steps: [],
          sources: [],
          destinations: [],
        }),
      ).loaded("failed", { items: [], next: null });

      s.expect(Locator.text("Send your first webhook")).toExist();
      s.expect(Locator.tag("pre")).toHaveText(
        /curl -X POST https:\/\/in\.acme\.test\/in\/k3v8q2x9\/hello/,
      );
      s.expect(Locator.text("Nothing failed")).toHaveCount(2);
    }),
  );
});

describe("DeliveriesPage", () => {
  it.effect("lists deliveries, and offers each state with its count", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({ params, search: { status: "failed" } }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        local: false,
        freshness: "live",
      });
      s.loaded("routing", routing())
        .loaded("failed", { count: 40, more: false })
        .loaded("pending", { count: 3, more: false })
        .loaded("page", {
          items: [
            delivery(1),
            delivery(2, {
              status: "pending",
              destination: "billing",
              completedAt: null,
              attemptCount: 0,
              lastOutcome: null,
              lastDurationMillis: null,
              responseStatus: null,
            }),
          ],
          next: deliveryId(2),
        });

      s.expect(Locator.text("Internal Server Error")).toExist();
      s.expect(Locator.text("Not sent yet")).toExist();
      s.expect(Locator.text("212 ms")).toExist();
      // The state chip shows the state the address names, and each state's
      // count beside it.
      const state = chip(s, "status");
      expect(state?.label).toBe("State");
      expect(state?.value).toBe("failed");
      expect(choicesOf(state)).toEqual([
        "All",
        "Failed 40",
        "Pending 3",
        "Delivered",
      ]);
      expect(chipLabels(s)).toEqual(["State", "Destination", "Created"]);
      s.expect(HtmlLocator.role("link", { name: "Older" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?status=failed&before=${deliveryId(2)}`,
      );
    }),
  );

  it.effect("a new choice starts the list again from its newest page", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({
          params,
          search: { status: "failed", before: deliveryId(9) },
        }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        local: false,
        freshness: "live",
      });
      s.loaded("routing", routing())
        .loaded("failed", { count: 0, more: false })
        .loaded("pending", { count: 0, more: false })
        .loaded("page", { items: [], next: null });

      // A scene shows this screen's own markup and not a child's, so the
      // filter's pick is given as the filter would have reported it.
      s.childEmit(
        Filter,
        "destination",
        FilterEvents.Picked({ value: "billing" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { destination: "billing" },
      });
      s.resolve(Router.PatchSearch, "navigated");

      // The state chip's × (a pick of All) leaves the address, and paging.
      s.childEmit(
        Filter,
        "status",
        FilterEvents.Picked({ value: "" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { status: undefined, before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  describe("a request beside the list", () => {
    // A request's two deliveries, then another request's.
    const rows = {
      items: [
        delivery(1),
        delivery(2, { requestId: requestId(1), destination: "billing" }),
        delivery(3, { destination: "audit" }),
      ],
      next: null,
    };
    const open = (search: { request?: ReturnType<typeof requestId> } = {}) =>
      HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({ params, search }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        local: false,
        freshness: "live",
      });
    const link = (destination: string) =>
      HtmlLocator.role("link", {
        name: `failed delivery to ${destination}`,
      });

    it.effect(
      "a row opens its request beside the list, and the list reads as before",
      () =>
        Effect.gen(function* () {
          const s = yield* open();
          s.loaded("routing", routing())
            .loaded("failed", { count: 3, more: false })
            .loaded("pending", { count: 0, more: false })
            .loaded("page", rows);
          s.expect(link("billing")).toHaveAttribute(
            "href",
            `/env/${environmentId}/deliveries?request=${requestId(1)}`,
          );
          s.click(link("billing")).expectExact(Router.PatchSearch);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(1) },
            history: "push",
          });
          s.resolve(Router.PatchSearch, "navigated");

          const opened = yield* open({ request: requestId(1) });
          opened
            .loaded("routing", routing())
            .loaded("failed", { count: 3, more: false })
            .loaded("pending", { count: 0, more: false })
            .loaded("page", rows);
          opened
            .expect(HtmlLocator.role("complementary", { name: "The request" }))
            .toExist();
          // The first of its rows, while none was moved to.
          opened.expect(Locator.attr("aria-current", "true")).toHaveCount(1);
          opened
            .expect(link("user-sync"))
            .toHaveAttribute("aria-current", "true");
          const page = opened.current
            .queryInfo()
            .find((query) => query.name === "page");
          expect(page?.args).not.toHaveProperty("request");
          // J goes to the request's other delivery, a row at a time.
          opened.fireDocument("keydown", { key: "j" });
          expect(opened.pending[0]?.command.args).toMatchObject({
            ref: { key: `DeliveryRow[${deliveryId(2)}]` },
          });
          expect(opened.pending[1]?.command.args).toMatchObject({
            patch: { request: requestId(1) },
            history: "replace",
          });
          opened.resolve(HtmlCommand.Focus, { found: true });
          opened.resolve(Router.PatchSearch, "navigated");
        }),
    );
  });
});

describe("RequestPage", () => {
  const received = new RequestDetail({
    id: requestId(1),
    environmentId,
    receivedAt: DateTime.makeUnsafe("2026-11-27T08:55:08Z"),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers: {
      "content-type": "application/json",
      "stripe-signature": "t=1795769708,v1=5257",
    },
    body: bytes('{"type":"payment_intent.succeeded","amount":4900}'),
  });
  const attempt = (number: number, status: number, body = "") =>
    new Attempt({
      id: AttemptId.make(`att_01M8E3EC4TV8ZV9Y0EM9DK42${number}0`),
      deliveryId: deliveryId(1),
      number,
      url: "https://api.acme.test/webhooks/clerk",
      startedAt: DateTime.makeUnsafe("2026-11-27T08:55:09Z"),
      durationMillis: 184,
      outcome: new Responded({
        status,
        contentType: "application/json",
        bodyExcerpt: bytes(body),
      }),
    });
  const open = () =>
    HtmlScene.make(RequestPageNoDeps, {
      route: AppRoute.Request({
        params: { ...params, requestId: requestId(1) },
      }),
      now,
      ingest,
      local: false,
      freshness: "polling",
      layout: "page" as const,
    });

  it.effect(
    "shows the request as it arrived, and each delivery's attempts",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", received).loaded("deliveries", [
          new DeliveryDetail({
            delivery: delivery(1, {
              destination: "billing-api",
              status: "delivered",
              responseStatus: 200,
            }),
            attempts: [attempt(1, 200)],
          }),
          new DeliveryDetail({
            delivery: delivery(2, { destination: "user-sync" }),
            attempts: [attempt(1, 500, '{"error":"user not found"}\nmore')],
          }),
        ]);

        s.expect(Locator.text("27 Nov, 08:55:08 UTC")).toExist();
        s.expect(Locator.text("1 of 2 failed")).toExist();
        s.expect(Locator.text("49 B · application/json")).toExist();
        s.expect(Locator.text("billing-api")).toExist();
        s.expect(
          Locator.text('Internal Server Error · {"error":"user not found"}'),
        ).toExist();
        s.expect(Locator.tag("pre")).toHaveText(
          /"type": "payment_intent\.succeeded",\s+"amount": 4900/,
        );
      }),
  );

  it.effect("switches between the body and the headers", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", received).loaded("deliveries", []);

      s.expect(Locator.text("Sent nowhere")).toExist();
      s.expect(HtmlLocator.role("tab", { name: "Headers 2" })).toExist();
      // The tabs are the kit's, and a scene does not run a child's update:
      // the tab picked is given as the tabs would have reported it.
      s.childEmit(
        Tabs,
        TabsEvents.Selected({ value: "headers", activationDirection: "right" }),
      )
        .expect(Locator.text("t=1795769708,v1=5257"))
        .toExist();
      s.expect(Locator.tag("pre")).toBeAbsent();
      s.childEmit(
        Tabs,
        TabsEvents.Selected({ value: "body", activationDirection: "left" }),
      )
        .expect(Locator.tag("pre"))
        .toExist();
    }),
  );
});

describe("ConnectionsPage", () => {
  const open = (local: boolean) =>
    HtmlScene.make(ConnectionsPageNoDeps, {
      route: AppRoute.Connections({ params }),
      now,
      ingest,
      local,
      freshness: "polling",
    }).pipe(
      Effect.tap((s) =>
        Effect.sync(() => s.loaded("sources", sources()).loaded("secrets", [])),
      ),
    );

  it.effect(
    "shows where each source is sent, and each destination's address below",
    () =>
      Effect.gen(function* () {
        const s = yield* open(false);
        s.loaded("routing", routing());

        s.expect(Locator.attr("data-route", "stripe")).toHaveText(
          /stripe.*billing.*audit/,
        );
        s.expect(Locator.attr("data-route", "github")).toHaveText(/billing/);
        s.expect(Locator.text("https://audit.acme.test/in")).toExist();
        s.expect(Locator.text("5 s to answer")).toExist();
        s.expect(Locator.text("Version 4 · applied 12m ago")).toExist();
        s.expect(Locator.text("durablehooks.config.ts")).toBeAbsent();
      }),
  );

  it.effect(
    "on a local stack, says the routing comes from the config file",
    () =>
      Effect.gen(function* () {
        const s = yield* open(true);
        s.loaded("routing", routing({ destinations: {}, connections: [] }));

        s.expect(Locator.text("durablehooks.config.ts")).toExist();
        s.expect(Locator.text("No connections")).toExist();
      }),
  );
});

describe("a delivery's last response", () => {
  it.effect("is said in a few words, whatever came of it", () =>
    Effect.sync(() => {
      expect(responseText(delivery(1))).toEqual({
        code: "500",
        text: "Internal Server Error",
      });
      expect(
        responseText(
          delivery(1, {
            lastOutcome: "Unreachable",
            responseStatus: null,
          }),
        ),
      ).toEqual({ code: null, text: "Could not connect" });
      expect(
        responseText(
          delivery(1, {
            status: "pending",
            lastOutcome: null,
            responseStatus: null,
          }),
        ),
      ).toEqual({ code: null, text: "Not sent yet" });
    }),
  );
});
