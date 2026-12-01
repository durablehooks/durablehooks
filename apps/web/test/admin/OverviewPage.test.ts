/**
 * The Overview, where the control plane opens: what it says of every
 * tenant over a window, who it names, what it flags, and what it says when
 * there is nothing to say. It is given what the API would have answered.
 */
import { describe, expect } from "bun:test";
import {
  OperatorDeadLetters,
  OperatorDirectorySizes,
  OperatorStorage,
} from "@durablehooks/api/AdminApi";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Component } from "@effect/ui";
import { DateTime, Effect } from "effect";
import {
  OverviewPageMessage,
  OverviewPageNoDeps,
  ReadUsageAgain,
} from "../../src/admin/pages/overview/OverviewPage.ts";
import { UsageTag } from "../../src/admin/queries/tags.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import {
  deadLetter,
  deletedEnvironmentId,
  deletedWorkspaceId,
  environmentId,
  figure,
  globexId,
  trend,
  hourlySeries,
  now,
  usageOverview,
  workspaceId,
} from "./fixtures.ts";
import { allRight, reading, report } from "./canary.ts";

/** The Overview, with a deployment that has no canary unless told. */
const open = (window?: "24h" | "7d" | "30d") =>
  HtmlScene.make(OverviewPageNoDeps, {
    route: AdminRoute.Overview({
      search: window === undefined ? {} : { window },
    }),
    now,
  }).pipe(
    Effect.tap((s) => Effect.sync(() => s.loaded("canary", reading(null)))),
  );

/** The same, its canary's report still to come. */
const openAlone = () =>
  HtmlScene.make(OverviewPageNoDeps, {
    route: AdminRoute.Overview({ search: {} }),
    now,
  });

describe("OverviewPage", () => {
  it.effect("says how much the service did, against the window before", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("overview", usageOverview());

      s.expect(HtmlLocator.role("heading", { name: "Overview" })).toExist();

      // The change alone; what it is against, for a pointer that rests on it.
      s.expect(figure("Received")).toHaveText(/^Received1,551↑\+29\.3%$/);
      s.expect(trend("Received")).toHaveAttribute(
        "title",
        "+29.3% on the day before",
      );
      s.expect(figure("Delivered")).toHaveText(/1,437/);
      // No arrow for no change.
      s.expect(figure("Failed")).toHaveText(/112.*No change/);
      s.expect(trend("Failed")).toHaveAttribute(
        "title",
        "The same as the day before",
      );
      s.expect(
        Locator.inside(
          figure("Failed"),
          Locator.attr("data-direction", "flat"),
        ),
      ).toExist();
      // A share is a value alone; what it is of, on the figure.
      s.expect(figure("Share failed")).toHaveText(/^Share failed7\.2%$/);
      s.expect(figure("Share failed")).toHaveAttribute(
        "title",
        "Of 1,549 settled",
      );
      // A machine's attempts count, and are named on the figure.
      s.expect(figure("Attempts")).toHaveText(/1,730/);
      s.expect(figure("Attempts")).toHaveAttribute(
        "title",
        "30 by machines listening",
      );

      s.expect(
        HtmlLocator.role("list", { name: "Deliveries per hour" }),
      ).toExist();
      s.expect(
        HtmlLocator.role("listitem", {
          name: "10:00 UTC: 60 delivered, 40 failed",
        }),
      ).toExist();
    }),
  );

  it.effect(
    "says how many webhooks were held by verification, apart from those received",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const overview = usageOverview();
        s.loaded(
          "overview",
          usageOverview({
            totals: { ...overview.totals, requests_rejected: 340 },
          }),
        );

        // Held webhooks are not among those received: they are said apart.
        s.expect(figure("Received")).toHaveText(/1,551.*340 held/);
        s.expect(Locator.attr("data-slot", "usage-held")).toExist();

        const none = yield* open();
        none.loaded("overview", usageOverview());
        none.expect(Locator.attr("data-slot", "usage-held")).toBeAbsent();
      }),
  );

  it.effect("says how large the service is, from the directory", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("overview", usageOverview());

      const tenants = Locator.attr("data-slot", "tenants");
      s.expect(tenants).toHaveText(/Workspaces12.*2 active · 1 new/);
      s.expect(tenants).toHaveText(/People30.*2 new/);
      // Suspended environments are what needs attention, said once there.
      s.expect(tenants).toHaveText(/Environments21.*4 active$/);
      s.expect(
        HtmlLocator.role("region", { name: "1 environment is suspended" }),
      ).toExist();

      // Nothing new is said by saying nothing.
      const quiet = yield* open();
      quiet.loaded(
        "overview",
        usageOverview({
          directory: new OperatorDirectorySizes({
            ...usageOverview().directory,
            workspacesCreated: 0,
            peopleCreated: 0,
          }),
        }),
      );
      quiet.expect(tenants).toHaveText(/^Workspaces122 activePeople30Env/);
    }),
  );

  it.effect(
    "names the busiest and the most failing, each opening its workspace over the same window",
    () =>
      Effect.gen(function* () {
        const s = yield* open("30d");
        s.loaded("overview", usageOverview({ window: "30d", grain: "day" }));

        const busiest = (locator: Locator.Locator) =>
          Locator.inside(Locator.attr("data-slot", "busiest"), locator);
        s.expect(
          busiest(HtmlLocator.role("link", { name: "Acme" })),
        ).toHaveAttribute("href", `/workspaces/${workspaceId}?window=30d`);
        s.expect(
          busiest(HtmlLocator.role("link", { name: "Globex" })),
        ).toHaveAttribute("href", `/workspaces/${globexId}?window=30d`);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "failing"),
            HtmlLocator.role("link"),
          ),
        ).toHaveCount(2);
        // A workspace the directory no longer has, and usage with none,
        // are said plainly and lead nowhere; what each is, on the name.
        s.expect(Locator.attr("data-slot", "deleted-workspace")).toHaveText(
          "Deleted workspace",
        );
        s.expect(
          Locator.attr("data-slot", "deleted-workspace"),
        ).toHaveAttribute("title", deletedWorkspaceId);
        s.expect(Locator.attr("data-slot", "no-workspace")).toHaveText(
          "No workspace",
        );
        s.expect(Locator.attr("data-slot", "no-workspace")).toHaveAttribute(
          "title",
          "Environments no workspace is known for",
        );
        s.expect(
          HtmlLocator.role("link", { name: "Deleted workspace" }),
        ).toBeAbsent();
        // Globex: 100 of 300 settled failed: twice here, and once in what
        // leads the page.
        s.expect(Locator.text("33.3%")).toHaveCount(3);
      }),
  );

  it.effect(
    "shows the environments nearest the storage limit, and links each",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("overview", usageOverview());

        // The limit is in each row's figures, not said again above them;
        // the share is the gauge's, and the figures' for a pointer.
        s.expect(Locator.text("Limit 10 GB each")).toBeAbsent();
        s.expect(Locator.text("8.6 GB of 10 GB")).toHaveAttribute(
          "title",
          "86.0%",
        );
        s.expect(
          HtmlLocator.role("meter", { name: "Storage of production" }),
        ).toHaveAttribute("aria-valuenow", "86.0");
        s.expect(
          HtmlLocator.role("link", { name: "production" }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        // A deleted environment still holds what it held when last measured.
        s.expect(
          HtmlLocator.role("link", { name: "Deleted environment" }),
        ).toHaveAttribute("href", `/environments/${deletedEnvironmentId}`);
        s.expect(Locator.text("48.2 MB of 10 GB")).toExist();
      }),
  );

  it.effect(
    "lists reports that could not be recorded, only when there are any",
    () =>
      Effect.gen(function* () {
        const none = yield* open();
        none.loaded("overview", usageOverview());
        none.expect(Locator.attr("data-slot", "dead-letters")).toBeAbsent();

        const some = yield* open();
        some.loaded(
          "overview",
          usageOverview({
            deadLetters: new OperatorDeadLetters({
              total: 3,
              recent: [deadLetter],
            }),
          }),
        );
        const letters = Locator.attr("data-slot", "dead-letters");
        some.expect(letters).toHaveText(/Reports not recorded3 reports/);
        // What leads says so too, and links here.
        some
          .expect(HtmlLocator.role("link", { name: "See them" }))
          .toHaveAttribute("href", "#reports-not-recorded");
        some.expect(letters).toHaveText(/3h ago/);
        some.expect(letters).toHaveText(/no such table usage_hourly/);
      }),
  );

  it.effect("keeps the window in the address", () =>
    Effect.gen(function* () {
      const s = yield* open("30d");
      s.loaded("overview", usageOverview({ window: "30d", grain: "day" }));
      s.expect(HtmlLocator.role("link", { name: "30d" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(HtmlLocator.role("link", { name: "24h" })).toHaveAttribute(
        "href",
        "/",
      );
      s.expect(HtmlLocator.role("link", { name: "7d" })).toHaveAttribute(
        "href",
        "/?window=7d",
      );
    }),
  );

  it.effect(
    "says nothing moved from nothing, rather than an infinite rise",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("overview", usageOverview({ previousTotals: {} }));
        s.expect(figure("Received")).toHaveText(/1,551.*New/);
        s.expect(trend("Received")).toHaveAttribute(
          "title",
          "None in the day before",
        );
        for (const nonsense of ["∞", "Infinity", "NaN"]) {
          s.expect(Locator.text(nonsense)).toBeAbsent();
        }
      }),
  );

  it.effect("says when a window had nothing in it", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "overview",
        usageOverview({
          totals: {},
          series: hourlySeries(),
          busiest: [],
          failing: [],
        }),
      );
      s.expect(figure("Received")).toHaveText(/0.*-100\.0%/);
      s.expect(figure("Share failed")).toHaveText("Share failed—");
      s.expect(Locator.text("Nothing settled in the last 24 hours")).toExist();
      // Nothing to rank is what the figures say: no empty tables under them.
      s.expect(Locator.attr("data-slot", "busiest")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "failing")).toBeAbsent();

      // Nothing either time is no comparison at all.
      const still = yield* open();
      still.loaded(
        "overview",
        usageOverview({ totals: {}, previousTotals: {}, busiest: [] }),
      );
      still.expect(figure("Delivered")).toHaveText("Delivered0");
    }),
  );

  it.effect("says when nobody has used the service yet", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "overview",
        usageOverview({
          totals: {},
          previousTotals: {},
          series: hourlySeries(),
          busiest: [],
          failing: [],
          storage: new OperatorStorage({
            limitBytes: 10_000_000_000,
            largest: [],
          }),
        }),
      );
      s.expect(Locator.text("Nothing has been reported yet")).toExist();
      s.expect(Locator.attr("data-slot", "usage-figures")).toBeAbsent();
      // The directory still says how large the service is.
      s.expect(Locator.attr("data-slot", "tenants")).toExist();
    }),
  );

  it.effect("says so while loading and when it could not be read", () =>
    Effect.gen(function* () {
      const loading = yield* open();
      loading.keepPending("overview");
      loading.expect(Locator.text("Loading…")).toExist();

      const failed = yield* open();
      failed.loadFailed(
        "overview",
        new Failure({
          reason: "unreachable",
          message: "The usage ledger could not answer.",
        }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          /This could not be loaded.*The usage ledger could not answer/,
        );
      failed
        .click(HtmlLocator.role("button", { name: "Try again" }))
        .expectExact(ReadUsageAgain);
      expect(failed.pending[0]?.command.invalidates).toEqual([UsageTag]);
      failed.resolve(ReadUsageAgain, Component.noop);
    }),
  );

  it.effect("reads again when asked", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(OverviewPageNoDeps, {
        route: AdminRoute.Overview({ search: {} }),
        now,
      });
      story.keepPending("overview");
      story.keepPending("canary");
      story
        .send(OverviewPageMessage.ClickedRetry())
        .expectExact(ReadUsageAgain);
      story.resolve(ReadUsageAgain, Component.noop);
    }),
  );
  it.effect(
    "leads with what needs an operator, most first, each linking to what deals with it",
    () =>
      Effect.gen(function* () {
        const s = yield* openAlone();
        s.loaded(
          "canary",
          reading(
            report({ lastCheckedAt: DateTime.add(now, { minutes: -20 }) }),
          ),
        ).loaded(
          "overview",
          usageOverview({
            deadLetters: new OperatorDeadLetters({
              total: 2,
              recent: [deadLetter],
            }),
          }),
        );

        const list = Locator.attr("data-slot", "attention-list");
        s.expect(list).toHaveText(
          /The canary may have stopped.*1 of 2 scenarios wrong.*Globex: 33\.3% of deliveries failed.*2 usage reports could not be recorded.*1 environment is suspended/,
        );
        s.expect(list).toHaveText(/Last checked 20m ago/);
        s.expect(
          HtmlLocator.role("link", { name: "See what is wrong" }),
        ).toHaveAttribute("href", "/canary?verdict=wrong");
        s.expect(
          HtmlLocator.role("link", { name: "Open the workspace" }),
        ).toHaveAttribute("href", `/workspaces/${globexId}?window=24h`);
        s.expect(
          HtmlLocator.role("link", { name: "See who suspended them" }),
        ).toHaveAttribute("href", "/log?action=environment.suspend");
        s.expect(Locator.attr("data-slot", "all-well")).toBeAbsent();
      }),
  );

  it.effect("says once, quietly, when nothing needs an operator", () =>
    Effect.gen(function* () {
      const s = yield* openAlone();
      s.loaded("canary", reading(allRight())).loaded(
        "overview",
        usageOverview({
          failing: [],
          directory: new OperatorDirectorySizes({
            ...usageOverview().directory,
            suspendedEnvironments: 0,
          }),
        }),
      );
      s.expect(Locator.attr("data-slot", "attention-list")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "all-well")).toHaveText(
        "Nothing needs attention.",
      );
    }),
  );

  it.effect(
    "a canary that cannot be read is said, and the usage still leads with its own",
    () =>
      Effect.gen(function* () {
        const s = yield* openAlone();
        s.loadFailed(
          "canary",
          new Failure({ reason: "unreachable", message: "No answer." }),
        ).keepPending("overview");
        s.expect(Locator.attr("data-slot", "attention-list")).toHaveText(
          /The canary could not be read/,
        );
        s.expect(Locator.text("Loading…")).toExist();
      }),
  );
});
