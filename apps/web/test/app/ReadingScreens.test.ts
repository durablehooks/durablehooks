/**
 * The screens that read an environment: Overview, Deliveries, one request,
 * and Connections. Each is given the result its queries would have had and
 * asked what it shows.
 */
import { describe, expect } from "bun:test";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Tabs, TabsEvents } from "@effect/ui-kit";
import { DateTime, Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import { responseText } from "../../src/app/components/Parts.ts";
import { ConnectionsPageNoDeps } from "../../src/app/pages/connections/ConnectionsPage.ts";
import { DeliveriesPageNoDeps } from "../../src/app/pages/deliveries/DeliveriesPage.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import {
  RequestPage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  alertsView,
  noAlerts,
  activity,
  delivery,
  deliveryId,
  environmentId,
  now,
  requestId,
  routing,
  source,
  sourceSecret,
  sources,
  noIssues,
  receivedBefore,
  neverReceived,
  issue,
  issues,
} from "./fixtures.ts";
import { chip, chipLabels, choicesOf } from "../ui/chips.ts";
import { retrying, unrouted } from "./timelines.ts";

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

  const at = (iso: string) => DateTime.makeUnsafe(iso);

  /** billing answers every attempt 503; app is fine. */
  const billingDown = activity({
    delivered: 18,
    failed: 0,
    retried: 12,
    pending: 12,
    destinations: [
      {
        destination: "billing",
        delivered: 0,
        failed: 0,
        retried: 12,
        retrying: 12,
        nextAttemptAt: at("2026-11-27T12:02:00Z"),
        lastAttempt: {
          at: at("2026-11-27T11:58:00Z"),
          durationMillis: 12,
          outcome: "Responded",
          status: 503,
        },
      },
      {
        destination: "app",
        delivered: 18,
        failed: 0,
        retried: 0,
        lastAttempt: {
          at: at("2026-11-27T11:59:00Z"),
          durationMillis: 2,
          outcome: "Responded",
          status: 200,
        },
      },
    ],
  });

  it.effect(
    "reads routing on every environment, to tell a new one from one whose requests have gone",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        expect(
          s.current.queryInfo().find((query) => query.name === "routing")?.args,
        ).toEqual({ environmentId });
        s.keepPending("activity");
      }),
  );

  it.effect("sums up the window: received, delivered, failed, response", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", activity());

      s.expect(Locator.text("12,482")).toExist();
      s.expect(Locator.text("+8.1% on the day before")).toExist();
      // The three pending now are in the whole: never 100% while some wait.
      s.expect(Locator.text("99.7%")).toExist();
      s.expect(Locator.text("13,904 of 13,947")).toExist();
      // A figure is a value and one line: no narration under it.
      s.expect(Locator.text("across 2 destinations")).toBeAbsent();
      s.expect(Locator.text("142 ms")).toExist();
      s.expect(Locator.text("p95 611 ms")).toExist();
    }),
  );

  it.effect(
    "draws a bar for each step, as tall as its share of the tallest",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", activity());

        const bars = HtmlLocator.role("listitem");
        s.expect(bars).toHaveCount(2);
        s.expect(
          Locator.attr("aria-label", "11:00 UTC: 600 delivered, 14 failed"),
        ).toExist();
        // 614 is the tallest, so the axis ends at 1,000.
        s.expect(Locator.text("1.0k")).toExist();
      }),
  );

  it.effect(
    "a destination answering every attempt 503 leads the page, and the figures count what waits on it",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", billingDown);

        const banner = Locator.attr("data-slot", "destination-alert");
        s.expect(banner).toHaveCount(1);
        s.expect(
          Locator.inside(banner, Locator.text("billing is failing")),
        ).toExist();
        s.expect(banner).toHaveText(
          /503 Service Unavailable · 2m ago · 12 retrying · next attempt in 2 min/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "View 12 deliveries" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?status=pending&destination=billing`,
        );
        // Never "all delivered" while twelve wait.
        s.expect(Locator.text("60.0%")).toExist();
        s.expect(Locator.text("18 of 30")).toExist();
        s.expect(Locator.text("12 retrying")).toExist();
        s.expect(Locator.text("Nothing failed")).toBeAbsent();
        s.expect(Locator.text("Every delivery was accepted.")).toBeAbsent();
      }),
  );

  it.effect(
    "a failing destination's banner opens its live issue, and says nothing of one it has not",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", billingDown);
        const openIssue = Locator.attr("data-slot", "open-issue");
        s.expect(openIssue).toBeAbsent();

        // An acknowledged one and an open one: the open one is opened.
        s.loaded(
          "issues",
          issues(
            issue(2, { kind: "timeout", state: "acknowledged" }),
            issue(1),
            issue(3, { destination: "app" }),
          ),
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "destination-alert"),
            HtmlLocator.role("link", { name: "Open issue" }),
          ),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/issues?issue=${issue(1).id}`,
        );
      }),
  );

  it.effect(
    "a failing destination's banner says whether anyone is alerted, and nothing leads the page without one",
    () =>
      Effect.gen(function* () {
        const line = Locator.attr("data-slot", "alerts-line");
        const banner = Locator.attr("data-slot", "destination-alert");
        const healthy = yield* open();
        healthy.loaded(
          "activity",
          activity({
            failed: 0,
            pending: 0,
            destinations: [billingDown.destinations[1]!],
          }),
        );
        healthy.expect(line).toBeAbsent();

        const s = yield* open();
        s.loaded("activity", billingDown);
        // A link in the banner, not a sentence: who is told is on hover.
        s.expect(Locator.inside(banner, line)).toHaveText("Set up alerts");
        s.expect(line).toHaveAttribute(
          "title",
          "No one is alerted when a destination fails",
        );
        s.expect(
          HtmlLocator.role("link", { name: "Set up alerts" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/settings?section=alerts`,
        );

        s.loaded(
          "alerts",
          alertsView({
            webhook: {
              host: "hooks.slack.com",
              lastFour: "WXYZ",
              setAt: now,
              setBy: "user_1",
            },
          }),
        );
        s.expect(line).toHaveText("Alerts on");
        s.expect(line).toHaveAttribute("title", "Alerts go to hooks.slack.com");
      }),
  );

  it.effect(
    "Destinations is a health table: each one's state, last answer, next try and share delivered, the failing first",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", billingDown);

        const rows = Locator.inside(
          Locator.attr("data-slot", "destinations"),
          Locator.attr("data-destination"),
        );
        s.expect(rows).toHaveCount(2);
        // The failing one first, though the activity listed it first too.
        s.expect(Locator.attr("data-slot", "destinations")).toHaveText(
          /billing.*app/,
        );
        const billing = Locator.attr("data-destination", "billing");
        const app = Locator.attr("data-destination", "app");
        s.expect(billing).toHaveText(/Failing/);
        // Where it goes is Connections': the glance names it, no more.
        s.expect(
          Locator.inside(billing, Locator.text("api.acme.test/hooks")),
        ).toBeAbsent();
        s.expect(billing).toHaveText(/503/);
        s.expect(billing).toHaveText(/Next try in 2 min/);
        s.expect(billing).toHaveText(/0 of 12/);
        s.expect(app).toHaveText(/Healthy/);
        s.expect(app).toHaveText(/200/);
        s.expect(app).toHaveText(/2 ms · 1m ago/);
        s.expect(app).toHaveText(/18 of 18/);
        s.expect(HtmlLocator.role("link", { name: "billing" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?destination=billing`,
        );
      }),
  );

  it.effect(
    "deliveries that ran out of retries are a banner of their own, after a failing destination",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "activity",
          activity({
            failed: 3,
            pending: 0,
            destinations: [
              {
                destination: "audit",
                delivered: 40,
                failed: 3,
                retried: 9,
                lastAttempt: {
                  at: at("2026-11-27T11:30:00Z"),
                  durationMillis: 5000,
                  outcome: "TimedOut",
                  status: null,
                },
              },
              ...billingDown.destinations,
            ],
          }),
        );

        const banners = Locator.attr("data-slot", "destination-alert");
        s.expect(banners).toHaveCount(2);
        // The failing destination first, though the activity lists audit
        // first: it failed more.
        s.expect(Locator.attr("data-slot", "attention-list")).toHaveText(
          /billing is failing.*Deliveries to audit failed/,
        );
        s.expect(Locator.attr("data-slot", "attention-list")).toHaveText(
          /Deliveries to audit failedTimed out after 5\.0 s · 30m ago · 3 failed/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "View 3 failed" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?status=failed&destination=audit`,
        );
        s.expect(Locator.attr("data-destination", "audit")).toHaveText(
          /Failed/,
        );
      }),
  );

  it.effect("more than two destinations needing a person are one banner", () =>
    Effect.gen(function* () {
      const s = yield* open();
      const down = (destination: string) => ({
        ...billingDown.destinations[0]!,
        destination,
      });
      s.loaded(
        "activity",
        activity({
          destinations: [down("billing"), down("crm"), down("audit")],
        }),
      );

      const banners = Locator.attr("data-slot", "destination-alert");
      s.expect(banners).toHaveCount(1);
      s.expect(banners).toHaveText(/3 destinations need attention/);
      s.expect(banners).toHaveText(/billing, crm and audit/);
      s.expect(
        HtmlLocator.role("link", { name: "View pending deliveries" }),
      ).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?status=pending`,
      );
    }),
  );

  it.effect("with every destination healthy, nothing leads the page", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "activity",
        activity({
          failed: 0,
          pending: 0,
          destinations: [billingDown.destinations[1]!],
        }),
      );

      s.expect(Locator.attr("data-slot", "attention-list")).toBeAbsent();
      s.expect(Locator.text("100%")).toExist();
      // Nothing failed is the 0 alone, with no line under it.
      s.expect(Locator.text("Nothing failed")).toBeAbsent();
      s.expect(Locator.attr("data-destination", "app")).toHaveText(/Healthy/);
    }),
  );

  it.effect(
    "a failure replayed and delivered since needs nobody: no banner, all delivered, and the chart keeps it",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const app = (
          failed: number,
          stillFailed: number | null,
          delivered: number,
          stillFailedMore = false,
        ) =>
          activity({
            delivered,
            failed,
            stillFailed,
            stillFailedMore,
            pending: 0,
            steps: [
              {
                at: at("2026-11-27T11:00:00Z"),
                delivered,
                failed,
                retried: 0,
              },
            ],
            sources: [
              {
                source: "orders",
                received: failed,
                delivered,
                failed,
                stillFailed,
                retried: 0,
              },
            ],
            destinations: [
              {
                destination: "app",
                delivered,
                failed,
                stillFailed,
                retried: 0,
                lastAttempt: {
                  at: at("2026-11-27T11:59:00Z"),
                  durationMillis: 2,
                  outcome: "Responded",
                  status: 200,
                },
              },
            ],
          });
        // It failed (500, retries run out), then was replayed and
        // delivered: one delivery.
        s.loaded("activity", app(1, 0, 1));

        s.expect(Locator.attr("data-slot", "destination-alert")).toBeAbsent();
        s.expect(Locator.text("100%")).toExist();
        s.expect(Locator.text("1 of 1")).toExist();
        // Nor does it say how many were replayed: the window's failures
        // less those failed still count more than replays.
        s.expect(Locator.text("replayed")).toBeAbsent();
        s.expect(Locator.attr("data-destination", "app")).toHaveText(/Healthy/);
        const orders = Locator.attr("data-source", "orders");
        const dot = (tone: string) =>
          Locator.inside(orders, Locator.attr("data-tone", tone));
        s.expect(orders).toHaveText(/1 of 1/);
        // Its dot is what is failed now, not what the window saw fail.
        s.expect(dot("success")).toExist();
        s.expect(dot("destructive")).toBeAbsent();
        // History: the failure is drawn where it happened.
        s.expect(
          Locator.attr("aria-label", "11:00 UTC: 1 delivered, 1 failed"),
        ).toExist();

        // Three failed, one replayed and delivered: the other two still
        // need a person.
        s.loaded("activity", app(3, 2, 1));
        const banner = Locator.attr("data-slot", "destination-alert");
        s.expect(banner).toHaveText(/Deliveries to app failed/);
        s.expect(banner).toHaveText(/200 OK · 1m ago · 2 failed/);
        s.expect(HtmlLocator.role("link", { name: "View 2 failed" })).toExist();
        s.expect(Locator.text("1 of 3")).toExist();
        s.expect(Locator.attr("data-destination", "app")).toHaveText(/Failed/);
        s.expect(orders).toHaveText(/1 of 3/);
        s.expect(dot("destructive")).toExist();
        s.expect(dot("success")).toBeAbsent();
        s.expect(Locator.text("replayed")).toBeAbsent();

        // More failed now than are counted: how many is not known, and the
        // window's failures never stand in for it. The banner says what
        // the window saw fail, in those words; nothing is counted as failed
        // now or as replayed, and no share or whole is said.
        s.loaded("activity", app(3, null, 1, true));
        s.expect(banner).toHaveText(/Deliveries to app failed/);
        s.expect(banner).toHaveText(
          /200 OK · 1m ago · 3 failed in the last day/,
        );
        // No count of what is failed now: every count of failures is the
        // window's.
        s.expect(banner).toHaveText(
          /^(?![\s\S]*\d failed(?! in the last day))/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "View failed deliveries" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "View 3 failed" }),
        ).toBeAbsent();
        s.expect(Locator.text("1,000+")).toExist();
        s.expect(Locator.text("1 of 4")).toBeAbsent();
        s.expect(Locator.text("25%")).toBeAbsent();
        s.expect(Locator.attr("data-destination", "app")).toHaveText(/Failed/);
        s.expect(Locator.attr("data-destination", "app")).toHaveText(
          /^(?![\s\S]* of )/,
        );
        s.expect(orders).toHaveText(/^(?![\s\S]* of )/);
        s.expect(dot("destructive")).toExist();
        s.expect(Locator.text("replayed")).toBeAbsent();

        // An answer from before what is failed still was counted says not
        // even that it is past the cap.
        s.loaded("activity", app(3, null, 1));
        s.expect(Locator.text("1,000+")).toBeAbsent();
        s.expect(banner).toHaveText(/3 failed in the last day/);
      }),
  );

  it.effect(
    "Sources says how each stands with verification, and links to what puts it right",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("issues", noIssues)
          .loaded("routing", AppliedRouting.none)
          .loaded("newest", receivedBefore)
          .loaded("alerts", noAlerts);
        s.loaded(
          "sources",
          sources(
            source("stripe"),
            source("github", { verify: "github", secret: sourceSecret() }),
            source("linear", { inRouting: false, destinations: [] }),
          ),
        ).loaded("activity", activity());

        const table = Locator.attr("data-slot", "sources");
        const row = (name: string) => Locator.attr("data-source", name);
        s.expect(Locator.inside(table, Locator.text("Not verified"))).toExist();
        s.expect(HtmlLocator.role("link", { name: "Set up" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/sources/stripe`,
        );
        s.expect(Locator.inside(table, Locator.text("Enforced"))).toExist();
        s.expect(Locator.inside(table, Locator.text("Verified"))).toBeAbsent();
        s.expect(
          Locator.inside(table, Locator.text("Not connected")),
        ).toExist();
        // Counted in the window: received and how much was delivered.
        s.expect(row("stripe")).toHaveText(/8,214/);
        s.expect(row("stripe")).toHaveText(/9,000 of 9,000/);
        s.expect(row("clerk")).toHaveText(/1,075 of 1,112/);
        // Routing names github, which sent nothing in the window.
        s.expect(row("github")).toHaveText(/—/);
        s.expect(HtmlLocator.role("link", { name: "stripe" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?source=stripe`,
        );
      }),
  );

  it.effect(
    "with more pending than were read, says the whole that waits, never a difference, and a destination counted nothing retrying after a 503 as Unknown",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "activity",
          activity({
            delivered: 18,
            failed: 0,
            pending: 1_001,
            retryingMore: true,
            destinations: [
              {
                destination: "billing",
                delivered: 0,
                failed: 0,
                retried: 0,
                pending: 1_000,
                retrying: 1_000,
                nextAttemptAt: at("2026-11-27T12:02:00Z"),
                lastAttempt: {
                  at: at("2026-11-27T11:58:00Z"),
                  durationMillis: 12,
                  outcome: "Responded",
                  status: 503,
                },
              },
              {
                destination: "app",
                delivered: 18,
                failed: 0,
                retried: 0,
                lastAttempt: {
                  at: at("2026-11-27T11:59:00Z"),
                  durationMillis: 2,
                  outcome: "Responded",
                  status: 503,
                },
              },
            ],
          }),
        );

        // Of the whole that waits, and how many retry, capped: never a
        // difference that may count some retrying as pending.
        s.expect(Locator.text("18 of 1,019")).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "stat"),
            Locator.text("1,000+"),
          ),
        ).toExist();
        s.expect(Locator.text("19 pending")).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "View pending deliveries" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?status=pending&destination=billing`,
        );
        const app = Locator.attr("data-destination", "app");
        s.expect(
          Locator.inside(app, Locator.attr("data-health", "Unknown")),
        ).toHaveAttribute("title", /too many deliveries pending to tell/);
        s.expect(app).toHaveText(/503/);
      }),
  );

  it.effect(
    "a source's Delivered counts its own deliveries waiting, and is marked only for its own retries",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        // stripe and github both go to billing; only github's are retrying.
        s.loaded(
          "activity",
          activity({
            sources: [
              {
                source: "stripe",
                received: 18,
                delivered: 18,
                failed: 0,
                retried: 0,
                pending: 1,
              },
              {
                source: "github",
                received: 5,
                delivered: 3,
                failed: 0,
                retried: 2,
                pending: 2,
                retrying: 2,
              },
            ],
          }),
        );

        const stripe = Locator.attr("data-source", "stripe");
        const github = Locator.attr("data-source", "github");
        // One queued and not yet tried is owed too.
        s.expect(stripe).toHaveText(/18 of 19/);
        s.expect(Locator.inside(stripe, Locator.attr("title"))).toHaveCount(0);
        s.expect(github).toHaveText(/3 of 5/);
        s.expect(Locator.inside(github, Locator.attr("title"))).toHaveAttribute(
          "title",
          "2 retrying",
        );
      }),
  );

  it.effect(
    "says a source's webhooks are captured, sent nowhere, only once the sources' overview says so",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("issues", noIssues)
          .loaded("routing", AppliedRouting.none)
          .loaded("newest", receivedBefore)
          .loaded("alerts", noAlerts);
        const quiet = activity({
          sources: [
            {
              source: "@acme",
              received: 1,
              delivered: 0,
              failed: 0,
              retried: 0,
            },
            {
              source: "stripe",
              received: 3,
              delivered: 0,
              failed: 0,
              retried: 0,
            },
          ],
        });
        s.loaded("activity", quiet);
        const stripe = Locator.attr("data-source", "stripe");
        s.expect(Locator.inside(stripe, Locator.text("Captured"))).toBeAbsent();
        s.expect(stripe).toHaveText(/—/);
        s.loaded(
          "sources",
          sources(source("stripe", { inRouting: false, destinations: [] })),
        );
        s.expect(stripe).toHaveText(/Captured/);
        const recipient = Locator.attr("data-source", "@acme");
        s.expect(recipient).toHaveText(/No deliveries/);
        s.expect(
          Locator.inside(
            recipient,
            HtmlLocator.role("link", { name: "To acme" }),
          ),
        ).toHaveAttribute("href", /origin=outgoing/);
      }),
  );

  /** A window in which nothing came, went or waits. */
  const nothingInWindow = activity({
    received: 0,
    receivedBefore: 0,
    delivered: 0,
    failed: 0,
    pending: 0,
    responseMillis: null,
    steps: [],
    sources: [],
    destinations: [],
  });
  const getStarted = Locator.attr("data-slot", "get-started");
  const sendWebhook = HtmlLocator.role("link", { name: "Send a webhook" });
  const windowLink = (label: string) =>
    HtmlLocator.role("link", { name: label });
  const unrouted = AppliedRouting.none;

  it.effect(
    "sends an environment that never received a webhook to Get started, with no figures that could only say zero",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("newest", neverReceived).loaded("activity", nothingInWindow);

        s.expect(
          Locator.inside(
            getStarted,
            HtmlLocator.role("link", { name: "Get started" }),
          ),
        ).toHaveAttribute("href", `/env/${params.environmentId}/setup`);
        s.expect(Locator.text("No webhooks yet")).toExist();
        // No figures, chart, destinations or window: each could only say
        // nothing, and contradict the panel.
        s.expect(Locator.text("Requests received")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "destinations")).toBeAbsent();
        s.expect(HtmlLocator.role("link", { name: "7d" })).toBeAbsent();
        // Nor a sources table with nothing in it.
        s.expect(Locator.attr("data-slot", "sources")).toBeAbsent();
        // Get started has the command: the Overview does not compete with it.
        s.expect(Locator.tag("pre")).toBeAbsent();
        s.expect(Locator.text("Nothing failed")).toBeAbsent();
      }),
  );

  it.effect(
    "with a source set up and no request kept, is the ordinary screen, with the way to send a webhook",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(source("stripe", { verify: "stripe", secret: null })),
        )
          .loaded("newest", neverReceived)
          .loaded("activity", nothingInWindow);

        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("No webhooks yet")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-alert")).toHaveText(
          /stripe has no secret/,
        );
        s.expect(Locator.attr("data-source", "stripe")).toHaveText(/No secret/);
        s.expect(Locator.text("Requests received")).toExist();
        s.expect(windowLink("7d")).toExist();
        s.expect(sendWebhook).toHaveAttribute(
          "href",
          `/env/${params.environmentId}/setup`,
        );
      }),
  );

  it.effect(
    "with routing and no request kept, is the ordinary screen: retention deletes requests, not routing",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("newest", neverReceived)
          .loaded("routing", routing())
          .loaded("activity", nothingInWindow);

        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("Requests received")).toExist();
        s.expect(windowLink("1h")).toExist();
        s.expect(windowLink("7d")).toExist();
        s.expect(Locator.text("No deliveries in the last day")).toExist();
        // Nothing says when the last one came: none is kept to say it.
        s.expect(Locator.text("Last received")).toBeAbsent();
        s.expect(sendWebhook).toExist();
      }),
  );

  it.effect(
    "a week that counted webhooks whose requests are gone keeps its window, figures and tables",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params, search: { window: "7d" } }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("sources", sources())
          .loaded("issues", noIssues)
          .loaded("alerts", noAlerts)
          .loaded("newest", neverReceived)
          .loaded("routing", unrouted)
          .loaded("activity", billingDown);

        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("No webhooks yet")).toBeAbsent();
        s.expect(windowLink("7d")).toHaveAttribute("aria-current", "true");
        s.expect(
          HtmlLocator.role("link", { name: "Requests received" }),
        ).toHaveAttribute("href", `/env/${environmentId}/requests?since=7d`);
        // This figure counts failures in the window. The sidebar owns the
        // link to the full backlog, which can include older failures.
        s.expect(Locator.text("Failed")).toExist();
        s.expect(HtmlLocator.role("link", { name: "Failed" })).toBeAbsent();
        s.expect(windowLink("24h")).toExist();
        s.expect(Locator.text("Requests received")).toExist();
        s.expect(Locator.attr("data-slot", "destination-alert")).toExist();
        s.expect(Locator.attr("data-destination", "billing")).toExist();
        // The window has webhooks in it: nothing to send to fill it.
        s.expect(sendWebhook).toBeAbsent();
      }),
  );

  it.effect(
    "with no request kept and nothing in the window, waits for routing before it calls the environment new",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("sources", sources())
          .loaded("issues", noIssues)
          .loaded("alerts", noAlerts)
          .loaded("newest", neverReceived)
          .loaded("activity", nothingInWindow)
          .keepPending("routing");

        s.expect(Locator.attr("data-slot", "loading")).toExist();
        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("Requests received")).toBeAbsent();
      }),
  );

  it.effect(
    "a quiet window of an environment that has received keeps its figures, and says when the last webhook came",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("newest", receivedBefore).loaded("activity", nothingInWindow);

        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("Requests received")).toExist();
        s.expect(Locator.text("Last received 41s ago")).toExist();
        s.expect(HtmlLocator.role("link", { name: "7d" })).toExist();
        // The tables say what the window held, never that nothing ever came.
        s.expect(Locator.text("No deliveries in the last day")).toExist();
        s.expect(Locator.text("No requests in the last day")).toExist();
        s.expect(Locator.text("No deliveries yet")).toBeAbsent();
        // It has received: the window's emptiness is said by its tables.
        s.expect(sendWebhook).toBeAbsent();
      }),
  );

  it.effect(
    "with nothing in the window, waits for the newest request before it calls the environment new",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("sources", sources())
          .loaded("issues", noIssues)
          .loaded("routing", AppliedRouting.none)
          .loaded("alerts", noAlerts)
          .loaded("activity", nothingInWindow)
          .keepPending("newest");

        s.expect(Locator.attr("data-slot", "loading")).toExist();
        s.expect(getStarted).toBeAbsent();
        s.expect(Locator.text("Requests received")).toBeAbsent();
      }),
  );

  it.effect(
    "with something in the window, shows it without waiting for the newest request",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OverviewPageNoDeps, {
          route: AppRoute.Overview({ params }),
          now,
          ingest,
          freshness: "live",
          local: null,
          workspaceId: null,
        });
        s.loaded("sources", sources())
          .loaded("issues", noIssues)
          .loaded("routing", AppliedRouting.none)
          .loaded("alerts", noAlerts)
          .loaded("activity", activity())
          .keepPending("newest");

        s.expect(Locator.text("12,482")).toExist();
        s.expect(getStarted).toBeAbsent();
      }),
  );
});

describe("DeliveriesPage", () => {
  it.effect(
    "says why the list is empty: none yet leads to Get started, none matching does not",
    () =>
      Effect.gen(function* () {
        const empty = (search: { readonly status?: "failed" }) =>
          HtmlScene.make(DeliveriesPageNoDeps, {
            route: AppRoute.Deliveries({ params, search }),
            now,
            ingest,
            environment: "production",
            local: false,
            freshness: "live",
            workspaceId: null,
          }).pipe(
            Effect.tap((s) =>
              Effect.sync(() =>
                s
                  .loaded("routing", routing())
                  .loaded("failed", { count: 0, more: false })
                  .loaded("pending", { count: 0, more: false })
                  .loaded("page", { items: [], next: null }),
              ),
            ),
          );
        const fresh = yield* empty({});
        fresh.expect(Locator.text("No deliveries yet")).toExist();
        fresh
          .expect(HtmlLocator.role("link", { name: "Get started" }))
          .toHaveAttribute("href", `/env/${params.environmentId}/setup`);

        const narrowed = yield* empty({ status: "failed" });
        narrowed.expect(Locator.text("No deliveries match")).toExist();
        narrowed
          .expect(HtmlLocator.role("link", { name: "Get started" }))
          .toBeAbsent();
      }),
  );

  it.effect("lists deliveries, and offers each state with its count", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({ params, search: { status: "failed" } }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        environment: "production",
        local: false,
        freshness: "live",
        workspaceId: null,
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
      // How long an attempt took is the attempt's detail, not a column's.
      s.expect(Locator.text("212 ms")).toBeAbsent();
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
        "Cancelled",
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
        environment: "production",
        local: false,
        freshness: "live",
        workspaceId: null,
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
    const open = (
      search: {
        readonly status?: "failed";
        readonly request?: ReturnType<typeof requestId>;
      } = {},
    ) =>
      HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({ params, search }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        environment: "production",
        local: false,
        freshness: "live",
        workspaceId: null,
      });
    const link = (destination: string) =>
      HtmlLocator.role("link", {
        name: `failed delivery to ${destination}`,
      });

    it.effect(
      "closed on a page none of its rows is on, focus goes back to the list, never to nothing",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(9) });
          s.loaded("routing", routing())
            .loaded("failed", { count: 3, more: false })
            .loaded("pending", { count: 0, more: false })
            .loaded("page", rows);
          s.fire(Locator.tag("table"), "focusin", { within: false });
          s.fireDocument("keydown", { key: "Escape" });
          expect(s.pending.map((each) => each.command.name)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          expect(s.pending[1]?.command.args).toMatchObject({
            ref: { key: "DeliveriesList" },
          });
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });
        }),
    );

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
          // Another row's click, with a request open, moves the panel in
          // the same step of history: Back closes it.
          opened.click(link("audit")).expectExact(Router.PatchSearch);
          expect(opened.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(3) },
            history: "replace",
          });
          opened.resolve(Router.PatchSearch, "navigated");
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

    describe("a replay that takes the open row out of Failed", () => {
      const failedOnly = (search: {
        readonly request?: ReturnType<typeof requestId>;
      }) =>
        open({ status: "failed", ...search }).pipe(
          Effect.tap((s) =>
            Effect.sync(() =>
              s
                .loaded("routing", routing())
                .loaded("failed", { count: 3, more: false })
                .loaded("pending", { count: 0, more: false })
                .loaded("page", rows),
            ),
          ),
        );
      /** The list read again once billing's delivery was replayed. */
      const replayed = {
        items: [delivery(1), delivery(3, { destination: "audit" })],
        next: null,
      };
      const panel = (s: { readonly view: unknown }) => {
        const [child] = Scene.children(s.view as never, RequestPage);
        return {
          key: child?.key,
          delivery: (child?.props as { delivery?: string } | undefined)
            ?.delivery,
        };
      };
      const atRequest = (request: ReturnType<typeof requestId>) =>
        AppRoute.Deliveries({
          params,
          search: { status: "failed", request },
        });

      it.effect(
        "keeps the panel on the row's delivery, and Esc and J still work",
        () =>
          Effect.gen(function* () {
            const s = yield* failedOnly({});
            s.click(link("billing")).expectExact(Router.PatchSearch);
            s.resolve(Router.PatchSearch, "navigated");
            s.props((props) => ({ ...props, route: atRequest(requestId(1)) }));
            const before = panel(s);
            expect(before.delivery).toBe(deliveryId(2));

            // Replay delivery, in the panel: the list read again has no
            // row of it, and the panel is the same one, on the same
            // delivery, not user-sync's beside it.
            s.loaded("page", replayed);
            expect(panel(s)).toEqual(before);
            s.expect(Locator.attr("aria-current", "true")).toBeAbsent();

            // Esc closes it, focus going to the list, as no row is left.
            s.fireDocument("keydown", { key: "Escape" });
            expect(s.pending.map((each) => each.command.name)).toEqual([
              "@effect/ui/Router/PatchSearch",
              HtmlCommand.Focus.name,
            ]);
            expect(s.pending[1]?.command.args).toMatchObject({
              ref: { key: "DeliveriesList" },
            });
            s.resolve(Router.PatchSearch, "navigated");
            s.resolve(HtmlCommand.Focus, { found: true });
          }),
      );

      it.effect("J from it moves to a row still listed", () =>
        Effect.gen(function* () {
          const s = yield* failedOnly({});
          s.click(link("billing")).expectExact(Router.PatchSearch);
          s.resolve(Router.PatchSearch, "navigated");
          s.props((props) => ({ ...props, route: atRequest(requestId(1)) }));
          s.loaded("page", replayed);
          s.fireDocument("keydown", { key: "j" });
          expect(s.pending[0]?.command.args).toMatchObject({
            ref: { key: `DeliveryRow[${deliveryId(3)}]` },
          });
          expect(s.pending[1]?.command.args).toMatchObject({
            patch: { request: requestId(3) },
          });
          s.resolve(HtmlCommand.Focus, { found: true });
          s.resolve(Router.PatchSearch, "navigated");
        }),
      );

      it.effect(
        "an address opened on the request keeps its delivery once the panel is used",
        () =>
          Effect.gen(function* () {
            const s = yield* failedOnly({ request: requestId(1) });
            const before = panel(s);
            expect(before.delivery).toBe(deliveryId(1));
            // Focus came into the panel, to press Replay delivery.
            s.fire(Locator.tag("table"), "focusin", { within: false });
            s.loaded("page", {
              items: [
                delivery(2, {
                  requestId: requestId(1),
                  destination: "billing",
                }),
                delivery(3, { destination: "audit" }),
              ],
              next: null,
            });
            expect(panel(s)).toEqual(before);
          }),
      );

      it.effect(
        "another request opened in its place opens on that request's own row",
        () =>
          Effect.gen(function* () {
            const s = yield* failedOnly({});
            s.click(link("billing")).expectExact(Router.PatchSearch);
            s.resolve(Router.PatchSearch, "navigated");
            // Back, or Edit and send, opened request 3 instead.
            s.props((props) => ({ ...props, route: atRequest(requestId(3)) }));
            expect(panel(s).delivery).toBe(deliveryId(3));
          }),
      );
    });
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
  const open = (search: { readonly step?: "verify" | "route" } = {}) =>
    HtmlScene.make(RequestPageNoDeps, {
      route: AppRoute.Request({
        params: { ...params, requestId: requestId(1) },
        search,
      }),
      now,
      ingest,
      environment: "production",
      local: false,
      freshness: "polling",
      layout: "page" as const,
      workspaceId: null,
    });

  it.effect(
    "shows the request as it arrived, and its timeline above the body",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ step: "route" });
        s.loaded("request", received).loaded("timeline", retrying());

        // Its facts, once, in the line under its title.
        s.expect(Locator.text("49 B · 27 Nov, 08:55:08 UTC")).toExist();
        s.expect(Locator.attr("data-slot", "timeline")).toExist();
        // Route chosen: where routing sent it.
        s.expect(Locator.attr("data-slot", "route")).toHaveText(
          /api-prod.*billing.*kai-laptop/,
        );
        s.expect(Locator.tag("pre")).toHaveText(
          /"type": "payment_intent\.succeeded",\s+"amount": 4900/,
        );
      }),
  );

  it.effect("switches between the body and the headers", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", received).loaded("timeline", unrouted());

      s.expect(Locator.attr("data-slot", "nothing-delivered")).toExist();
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
      via: null,
    }).pipe(
      Effect.tap((s) =>
        Effect.sync(() =>
          s
            .loaded("providers", [])
            .loaded("sources", sources())
            .loaded("secrets", [])
            .loaded("activity", activity({ destinations: [] })),
        ),
      ),
    );

  it.effect(
    "withholds the delivered percentage when pending counts are incomplete",
    () =>
      Effect.gen(function* () {
        const s = yield* open(false);
        s.loaded("routing", routing());
        const destinations = [
          {
            destination: "billing",
            delivered: 1,
            failed: 0,
            retried: 0,
            lastAttempt: null,
          },
        ];
        s.loaded("activity", activity({ destinations }));
        s.expect(Locator.text("100%")).toExist();
        s.loaded("activity", activity({ destinations, retryingMore: true }));
        s.expect(Locator.text("100%")).toBeAbsent();
      }),
  );

  it.effect(
    "says no number of retries for a destination a machine sends to, which is never retried",
    () =>
      Effect.gen(function* () {
        const s = yield* open(false);
        s.loaded(
          "routing",
          routing({
            destinations: {
              app: {
                url: "http://localhost:3000/hooks",
                via: "listen",
                retries: 3,
              },
            },
            connections: [{ source: "stripe", destination: "app" }],
          }),
        );

        s.expect(Locator.attr("data-destination", "app")).toHaveText(
          /via dh listen/,
        );
        s.expect(Locator.text("3 retries")).toBeAbsent();
      }),
  );

  it.effect(
    "shows where each source is sent, and each destination's address below",
    () =>
      Effect.gen(function* () {
        const s = yield* open(false);
        s.loaded("routing", routing());

        // In words where the lines are not drawn: a narrow screen.
        s.expect(Locator.attr("data-route", "stripe")).toHaveText(
          /To billing, audit/,
        );
        s.expect(Locator.attr("data-route", "github")).toHaveText(/To billing/);
        s.expect(Locator.text("https://audit.acme.test/in")).toExist();
        s.expect(Locator.text("5 s to answer")).toExist();
        s.expect(Locator.text("3 retries")).toExist();
        s.expect(Locator.text("Version 4 · applied 12m ago")).toExist();
        s.expect(Locator.text("durablehooks.config.ts")).toBeAbsent();
      }),
  );

  it.effect("on a local stack with nothing connected, says so", () =>
    Effect.gen(function* () {
      const s = yield* open(true);
      s.loaded("routing", routing({ destinations: {}, connections: [] }));

      s.expect(Locator.text("No endpoints")).toExist();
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
