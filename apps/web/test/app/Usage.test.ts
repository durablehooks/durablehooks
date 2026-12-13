/**
 * A workspace's plan and usage on the dashboard (docs/billing.md, "What a
 * workspace sees"): Settings' Usage section in each state, and the
 * Overview's banner from `near` on. Each scene is given the usage answer
 * the API would have, and read for what a person sees.
 */
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { describe, expect, test } from "bun:test";
import { SignInMethods } from "@durablehooks/api/Api";
import { it } from "@durablehooks/testing/it";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Component } from "@effect/ui";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import * as Format from "../../src/lib/format.ts";
import * as Usage from "../../src/app/domain/Usage.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import {
  bothUnread,
  ReadSettingsAgain,
  SettingsPageMessage,
  SettingsPageNoDeps,
  usageUnread,
} from "../../src/app/pages/settings/SettingsPage.ts";
import { SignInMethodsTag, UsageTag } from "../../src/app/queries/tags.ts";
import { AppRoute, type SettingsSection } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  activity,
  billingOff,
  environment,
  environmentId,
  noAlerts,
  noIssues,
  receivedBefore,
  neverReceived,
  now,
  planUsage,
  sources,
  workspace,
} from "./fixtures.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";
const unreachable = new Failure({
  reason: "unreachable",
  message: "Durablehooks could not be reached. Try again.",
});
const methodsOff = new SignInMethods({ mail: false, passkeys: false });
const usageLink = HtmlLocator.role("link", { name: "Usage" });

describe("Settings' Usage", () => {
  const settingsProps = (section: SettingsSection) => ({
    route: AppRoute.Settings({ params, search: { section } }),
    now,
    ingest,
    place: {
      workspace: workspace(),
      environment: environment(),
      environments: [environment()],
    },
    viewerId: "user_1",
  });
  const open = (section: SettingsSection) =>
    HtmlScene.make(SettingsPageNoDeps, settingsProps(section)).pipe(
      Effect.tap((s) => Effect.sync(() => s.loaded("methods", methodsOff))),
    );
  const figure = Locator.attr("data-slot", "usage-figure");
  const badge = Locator.attr("data-slot", "usage-state");

  it.effect("reads the workspace's usage, and never with sign-in off", () =>
    Effect.gen(function* () {
      const s = yield* open("general");
      s.loaded("members", []);
      expect(
        s.current.queryInfo().find((query) => query.name === "usage")?.args,
      ).toEqual({ workspaceId: workspace().id });
      s.keepPending("usage");

      const local = yield* HtmlScene.make(SettingsPageNoDeps, {
        ...settingsProps("usage"),
        place: null,
        viewerId: null,
      });
      expect(
        local.current.queryInfo().find((query) => query.name === "usage")?.args,
      ).toBeUndefined();
      local.expect(usageLink).toBeAbsent();
      local.expect(Locator.text("Local environment")).toExist();
    }),
  );

  it.effect(
    "with billing off, lists no Usage, and an address that names it shows General",
    () =>
      Effect.gen(function* () {
        const s = yield* open("usage");
        s.loaded("usage", billingOff);

        s.expect(usageLink).toBeAbsent();
        s.expect(figure).toBeAbsent();
        s.expect(Locator.text(`${ingest}/<source>`)).toExist();
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
      }),
  );

  it.effect(
    "while ok: the plan, the period, the figure and the limits, with no badge",
    () =>
      Effect.gen(function* () {
        const s = yield* open("usage");
        s.loaded("usage", planUsage());

        s.expect(usageLink).toHaveAttribute("aria-current", "page");
        s.expect(Locator.attr("data-slot", "plan")).toHaveText("Free");
        s.expect(Locator.text("1 Dec – 31 Dec")).toExist();
        s.expect(figure).toHaveText(/Billable deliveries/);
        s.expect(Locator.attr("data-slot", "usage-used")).toHaveText("8,512");
        s.expect(figure).toHaveText(/of 10,000/);
        s.expect(HtmlLocator.role("meter")).toHaveAttribute(
          "aria-valuenow",
          "85.1",
        );
        s.expect(badge).toBeAbsent();
        // The plan's other limits, as labels and values.
        s.expect(Locator.text("History kept")).toExist();
        s.expect(Locator.text("3 days")).toExist();
        s.expect(Locator.text("Environments allowed")).toExist();
        s.expect(Locator.text("Members allowed")).toExist();
        s.expect(Locator.text("Retries allowed")).toExist();
        s.expect(Locator.text("9")).toExist();
        // Nothing to buy yet, so nothing offers to.
        s.expect(HtmlLocator.role("button", { name: /upgrade/i })).toBeAbsent();
      }),
  );

  it.effect("a paid plan's limits that are none say Unlimited", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded("usage", planUsage({ plan: "pro", used: 1200 }));

      s.expect(Locator.attr("data-slot", "plan")).toHaveText("Pro");
      s.expect(Locator.text("30 days")).toExist();
      s.expect(Locator.text("Unlimited")).toHaveCount(2);
      s.expect(figure).toHaveText(/of 250,000/);
    }),
  );

  it.effect("near: a badge that says so, and a gauge in the warning tone", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded("usage", planUsage({ used: 9120, state: "near" }));

      s.expect(badge).toHaveText("Near limit");
      s.expect(Locator.attr("data-slot", "usage-used")).toHaveText("9,120");
    }),
  );

  it.effect("reached: Limit reached", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded("usage", planUsage({ used: 10_240, state: "reached" }));

      s.expect(badge).toHaveText("Limit reached");
      s.expect(HtmlLocator.role("meter")).toHaveAttribute(
        "aria-valuenow",
        "100.0",
      );
    }),
  );

  it.effect("refused: until the period's end, said as its day", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded("usage", planUsage({ used: 11_004, state: "refused" }));

      s.expect(badge).toHaveText("Refused until 1 Jan");
      s.expect(Locator.attr("data-slot", "usage-used")).toHaveText("11,004");
    }),
  );

  it.effect("lists each environment with its deliveries and its share", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded("usage", planUsage());

      const table = Locator.attr("data-slot", "usage-environments");
      s.expect(Locator.inside(table, HtmlLocator.role("row"))).toHaveCount(3);
      s.expect(
        HtmlLocator.role("columnheader", { name: "Billable deliveries" }),
      ).toExist();
      s.expect(Locator.inside(table, Locator.text("production"))).toExist();
      s.expect(Locator.inside(table, Locator.text("8,000"))).toExist();
      s.expect(Locator.inside(table, Locator.text("94.0%"))).toExist();
      s.expect(Locator.inside(table, Locator.text("staging"))).toExist();
      s.expect(Locator.inside(table, Locator.text("512"))).toExist();
      s.expect(Locator.inside(table, Locator.text("6.0%"))).toExist();
    }),
  );

  it.effect("an empty period has no share, and no environments a state", () =>
    Effect.gen(function* () {
      const s = yield* open("usage");
      s.loaded(
        "usage",
        planUsage({ used: 0, environments: [{ name: "production", used: 0 }] }),
      );
      const table = Locator.attr("data-slot", "usage-environments");
      s.expect(Locator.inside(table, Locator.text("—"))).toExist();
      s.expect(Locator.inside(table, Locator.text("0"))).toExist();

      const none = yield* open("usage");
      none.loaded("usage", planUsage({ used: 0, environments: [] }));
      none
        .expect(
          Locator.inside(
            Locator.attr("data-slot", "usage-environments"),
            Locator.text("No environments"),
          ),
        )
        .toExist();
    }),
  );

  it.effect(
    "a read that failed is one line with Try again, and hides Usage",
    () =>
      Effect.gen(function* () {
        const s = yield* open("usage");
        s.loadFailed("usage", unreachable);

        s.expect(HtmlLocator.role("alert")).toHaveText(new RegExp(usageUnread));
        s.expect(HtmlLocator.role("button", { name: "Try again" })).toExist();
        s.expect(usageLink).toBeAbsent();
        s.expect(figure).toBeAbsent();
      }),
  );

  it.effect("with both reads failed, says it once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        SettingsPageNoDeps,
        settingsProps("general"),
      );
      s.loaded("members", []);
      s.loadFailed("methods", unreachable).loadFailed("usage", unreachable);

      s.expect(HtmlLocator.role("alert")).toHaveCount(1);
      s.expect(HtmlLocator.role("alert")).toHaveText(new RegExp(bothUnread));
      s.expect(HtmlLocator.role("button", { name: "Try again" })).toHaveCount(
        1,
      );
    }),
  );

  it.effect("Try again reads the usage again", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(
        SettingsPageNoDeps,
        settingsProps("usage"),
      );
      story.loaded("methods", methodsOff);
      story.loadFailed("usage", unreachable);
      story
        .send(SettingsPageMessage.ClickedReadAgain())
        .expectExact(ReadSettingsAgain);
      expect(story.pending[0]?.command.invalidates).toEqual([
        SignInMethodsTag,
        UsageTag,
      ]);
      story.resolve(ReadSettingsAgain, Component.noop);
    }),
  );
});

describe("the Overview's usage banner", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const open = (workspaceId: WorkspaceId | null = workspace().id) =>
    HtmlScene.make(OverviewPageNoDeps, {
      route: AppRoute.Overview({ params }),
      now,
      ingest,
      freshness: "live",
      local: null,
      workspaceId,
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
  const banner = Locator.attr("data-slot", "usage-alert");
  /** Nothing failing: no banner but the usage's. */
  const quiet = activity({ failed: 0, pending: 0, destinations: [] });
  const list = Locator.attr("data-slot", "attention-list");

  /** billing answers every attempt 503: a banner of its own. */
  const billingDown = activity({
    delivered: 0,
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
    ],
  });

  it.effect("is not read with sign-in off", () =>
    Effect.gen(function* () {
      const s = yield* open(null);
      s.loaded("activity", quiet);
      expect(
        s.current.queryInfo().find((query) => query.name === "usage")?.args,
      ).toBeUndefined();
      s.expect(banner).toBeAbsent();
    }),
  );

  it.effect("says nothing with billing off, while ok, or when unread", () =>
    Effect.gen(function* () {
      for (const answer of [billingOff, planUsage()]) {
        const s = yield* open();
        s.loaded("activity", quiet).loaded("usage", answer);
        s.expect(banner).toBeAbsent();
        s.expect(list).toBeAbsent();
      }
      const failed = yield* open();
      failed.loaded("activity", quiet).loadFailed("usage", unreachable);
      failed.expect(banner).toBeAbsent();
    }),
  );

  it.effect("near: the warning, the line of facts and View usage", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", quiet);
      s.loaded("usage", planUsage({ used: 9120, state: "near" }));

      s.expect(
        HtmlLocator.role("region", { name: "Near the Free plan's limit" }),
      ).toExist();
      s.expect(banner).toHaveText(/9,120 of 10,000 deliveries this month/);
      s.expect(
        HtmlLocator.role("link", { name: "View usage" }),
      ).toHaveAttribute("href", `/env/${environmentId}/settings?section=usage`);
    }),
  );

  it.effect("reached: the limit reached, in the same line of facts", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", quiet);
      s.loaded("usage", planUsage({ used: 10_240, state: "reached" }));

      s.expect(
        HtmlLocator.role("region", { name: "Free plan's limit reached" }),
      ).toExist();
      s.expect(banner).toHaveText(/10,240 of 10,000 deliveries this month/);
    }),
  );

  it.effect("refused: webhooks refused until the period ends", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", quiet);
      s.loaded("usage", planUsage({ used: 11_004, state: "refused" }));

      s.expect(
        HtmlLocator.role("region", { name: "Over the Free plan's limit" }),
      ).toExist();
      s.expect(banner).toHaveText(
        /Webhooks refused until 1 Jan · 11,004 of 10,000 deliveries/,
      );
      s.expect(HtmlLocator.role("link", { name: "View usage" })).toExist();
    }),
  );

  it.effect("comes after a failing destination, unless refused", () =>
    Effect.gen(function* () {
      const near = yield* open();
      near.loaded("activity", billingDown);
      near.loaded("usage", planUsage({ used: 9120, state: "near" }));
      near
        .expect(list)
        .toHaveText(/billing is failing.*Near the Free plan's limit/);

      const refused = yield* open();
      refused.loaded("activity", billingDown);
      refused.loaded("usage", planUsage({ used: 11_004, state: "refused" }));
      refused
        .expect(list)
        .toHaveText(/Over the Free plan's limit.*billing is failing/);
    }),
  );
});

describe("Usage's words", () => {
  test("names the plan and the period's days in UTC", () => {
    const usage = planUsage();
    expect(Usage.planTitle("scale")).toBe("Scale");
    expect(Usage.periodText(usage.period)).toBe("1 Dec – 31 Dec");
    expect(
      Usage.periodText({
        start: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
        end: DateTime.makeUnsafe("2027-03-01T00:00:00Z"),
      }),
    ).toBe("1 Feb – 28 Feb");
    expect(Format.dayOfMonth(DateTime.makeUnsafe("2026-12-31T23:59:59Z"))).toBe(
      "31 Dec",
    );
  });

  test("draws refused alone in the destructive tone", () => {
    expect(Usage.toneOf("ok")).toBe("default");
    expect(Usage.toneOf("near")).toBe("warning");
    expect(Usage.toneOf("reached")).toBe("warning");
    expect(Usage.toneOf("refused")).toBe("destructive");
    expect(Usage.bannerOf(planUsage({ state: "refused" }))?.tone).toBe(
      "destructive",
    );
    expect(Usage.bannerOf(planUsage({ state: "near" }))?.tone).toBe("warning");
    expect(Usage.bannerOf(planUsage())).toBeUndefined();
  });

  test("says why a delivery is the unit, for the tip beside the figure", () => {
    expect(Usage.unitTip).toBe(
      "A delivery is one webhook sent to one destination. Retries, replays of a delivery, held webhooks and test events are free; a replay to a destination connected since is a new delivery",
    );
  });

  test("says a limit, or that there is none", () => {
    expect(Usage.limitText(null)).toBe("Unlimited");
    expect(Usage.limitText(2)).toBe("2");
    expect(Usage.daysText(1)).toBe("1 day");
    expect(Usage.daysText(90)).toBe("90 days");
  });
});
