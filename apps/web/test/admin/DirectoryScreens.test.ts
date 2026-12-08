/**
 * The Workspaces list and one workspace: what each shows, how a list is
 * narrowed and paged, and where each row leads. Each is given what its
 * query would have had.
 */
import { describe, expect } from "bun:test";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { Component } from "@effect/ui";
import {
  deletedEnvironments,
  ReadWorkspaceUsageAgain,
  WorkspacePageMessage,
  WorkspacePageNoDeps,
} from "../../src/admin/pages/workspaces/WorkspacePage.ts";
import {
  busiestShown,
  listWindow,
  WorkspacesPageMessage,
  WorkspacesPageNoDeps,
} from "../../src/admin/pages/workspaces/WorkspacesPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import {
  deletedEnvironmentId,
  deletedWorkspaceId,
  environmentId,
  figure,
  globexId,
  now,
  otherUsage,
  rowWith,
  workspace,
  workspaceDetail,
  workspaceId,
  workspacesUsage,
  workspaceUsage,
  workspaceUsageDetail,
} from "./fixtures.ts";

const unreachable = new Failure({
  reason: "unreachable",
  message: "The usage ledger could not answer.",
});

const list = (
  search: {
    order?: "newest" | "busiest";
    name?: string;
    before?: WorkspaceId;
  } = {},
) =>
  HtmlScene.make(WorkspacesPageNoDeps, {
    route: AdminRoute.Workspaces({ search }),
    now,
  });

const older = new WorkspaceSummary({
  id: WorkspaceId.make("wsp_older"),
  name: "Globex",
  createdAt: DateTime.makeUnsafe("2026-10-01T09:00:00Z"),
  memberCount: 1,
  environmentCount: 1,
});

describe("WorkspacesPage", () => {
  it.effect("shows each workspace's size and age, and opens it", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("page", { items: [workspace, older], next: null });
      s.keepPending("usage");

      s.expect(HtmlLocator.role("row")).toHaveCount(3);
      s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}`,
      );
      // The counts are their columns', said nowhere else in the row.
      s.expect(rowWith("Acme")).toHaveText(/^Acme22/);
      s.expect(Locator.text("2 members · 2 environments")).toBeAbsent();
      s.expect(Locator.text("7d ago")).toExist();
      s.expect(Locator.text("1 Oct 2026")).toExist();
    }),
  );

  it.effect("narrows by a fragment of the name, in the address", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("page", { items: [workspace], next: null });
      s.keepPending("usage");
      s.fire(Locator.attr("data-slot", "search-form"), "submit", {
        entries: [["q", "  acm "]],
      }).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { name: "acm", before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");

      const narrowed = yield* list({ name: "zzz" });
      narrowed.loaded("page", { items: [], next: null });
      narrowed.expect(Locator.text("No workspace matches")).toExist();
      narrowed
        .expect(HtmlLocator.role("link", { name: "Clear the search" }))
        .toHaveAttribute("href", "/workspaces");
      narrowed
        .expect(
          HtmlLocator.role("searchbox", { name: "Find workspaces by name" }),
        )
        .toHaveAttribute("value", "zzz");
    }),
  );

  it.effect("clears the fragment when the field is sent empty", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(WorkspacesPageNoDeps, {
        route: AdminRoute.Workspaces({ search: { name: "acme" } }),
        now,
      });
      story.loaded("page", { items: [workspace], next: null });
      story.keepPending("usage");
      story
        .send(WorkspacesPageMessage.SubmittedSearch({ text: "   " }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { name: undefined },
      });
      story.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect("pages back, keeping the fragment", () =>
    Effect.gen(function* () {
      const s = yield* list({ name: "a" });
      s.loaded("page", { items: [workspace], next: workspace.id });
      s.keepPending("usage");
      s.expect(HtmlLocator.role("link", { name: "Older" })).toHaveAttribute(
        "href",
        `/workspaces?name=a&before=${workspace.id}`,
      );

      const back = yield* list({ before: workspace.id });
      back.loaded("page", { items: [], next: null });
      back.expect(Locator.text("Nothing older")).toExist();
    }),
  );

  it.effect("says when there are none, while loading, and on failure", () =>
    Effect.gen(function* () {
      const empty = yield* list();
      empty.loaded("page", { items: [], next: null });
      empty.expect(Locator.text("No workspaces yet")).toExist();

      const loading = yield* list();
      loading.keepPending("page");
      loading.expect(Locator.text("Loading…")).toExist();

      const failed = yield* list();
      failed.loadFailed(
        "page",
        new Failure({
          reason: "unreachable",
          message: "The control plane could not be reached. Try again.",
        }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);
    }),
  );
});

describe("WorkspacesPage, by usage", () => {
  it.effect(
    "draws the page at once, and gains each row's numbers when they arrive",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("page", { items: [workspace, older], next: null });
        // The directory's page, before any usage: dashes, not zeros.
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toExist();
        s.expect(rowWith("Acme")).toHaveText(/Acme.*—.*—/);
        s.expect(
          HtmlLocator.role("columnheader", { name: "Received, 7d" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("columnheader", { name: "Failed, 7d" }),
        ).toExist();

        // Asked for this page's workspaces, in its order, over one window.
        s.loaded(
          "usage",
          workspacesUsage([
            workspaceUsage(),
            workspaceUsage({
              workspaceId: older.id,
              name: "Globex",
              meters: {},
              activeEnvironments: 0,
            }),
          ]),
        );
        s.expect(rowWith("Acme")).toHaveText(/Acme.*1,204.*12/);
        s.expect(rowWith("Globex")).toHaveText(/Globex.*0.*0/);
        s.expect(Locator.attr("data-slot", "usage-unread")).toBeAbsent();
      }),
  );

  it.effect(
    "keeps the list when its usage cannot be read, and says so once",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("page", { items: [workspace, older], next: null });
        s.loadFailed("usage", unreachable);
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toExist();
        s.expect(Locator.attr("title", "Usage has not been read")).toHaveCount(
          4,
        );
        s.expect(Locator.attr("data-slot", "usage-unread")).toHaveText(
          "Usage could not be read. The usage ledger could not answer.",
        );
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
      }),
  );

  it.effect("offers Newest and Busiest, in the address", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("page", { items: [workspace], next: null });
      s.keepPending("usage");
      s.expect(HtmlLocator.role("link", { name: "Newest" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(HtmlLocator.role("link", { name: "Busiest" })).toHaveAttribute(
        "href",
        "/workspaces?order=busiest",
      );
    }),
  );

  it.effect(
    "ranks by what was received, says who is gone, and does not search",
    () =>
      Effect.gen(function* () {
        const s = yield* list({ order: "busiest" });
        s.loaded(
          "busiest",
          workspacesUsage([
            workspaceUsage(),
            otherUsage.globex,
            otherUsage.deleted,
            otherUsage.none,
          ]),
        );
        s.expect(HtmlLocator.role("link", { name: "Busiest" })).toHaveAttribute(
          "aria-current",
          "true",
        );
        s.expect(Locator.attr("data-slot", "search-form")).toBeAbsent();
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
          "href",
          `/workspaces/${workspaceId}`,
        );
        s.expect(HtmlLocator.role("link", { name: "Globex" })).toHaveAttribute(
          "href",
          `/workspaces/${globexId}`,
        );
        s.expect(Locator.attr("data-slot", "deleted-workspace")).toHaveText(
          "Deleted workspace",
        );
        s.expect(
          Locator.attr("data-slot", "deleted-workspace"),
        ).toHaveAttribute("title", deletedWorkspaceId);
        s.expect(Locator.attr("data-slot", "no-workspace")).toExist();
        // The window is in the headings, as on Newest; no footnote says it.
        s.expect(
          HtmlLocator.role("columnheader", { name: "Received, 7d" }),
        ).toExist();
        s.expect(Locator.text("Top 50")).toBeAbsent();
        expect([listWindow, busiestShown]).toEqual(["7d", 50]);
      }),
  );

  it.effect("says when nothing was received in the window", () =>
    Effect.gen(function* () {
      const s = yield* list({ order: "busiest" });
      s.loaded("busiest", workspacesUsage([]));
      s.expect(
        Locator.text("Nothing was received in the last 7 days"),
      ).toExist();

      const failed = yield* list({ order: "busiest" });
      failed.loadFailed("busiest", unreachable);
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);
    }),
  );

  it.effect("searching goes back to Newest, where a name narrows", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(WorkspacesPageNoDeps, {
        route: AdminRoute.Workspaces({ search: { order: "busiest" } }),
        now,
      });
      story.keepPending("busiest");
      story
        .send(WorkspacesPageMessage.SubmittedSearch({ text: "acme" }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { order: undefined, name: "acme" },
      });
      story.resolve(Router.PatchSearch, "navigated");
    }),
  );
});

describe("WorkspacePage", () => {
  const open = () =>
    HtmlScene.make(WorkspacePageNoDeps, {
      route: AdminRoute.Workspace({ params: { workspaceId } }),
      now,
    });

  it.effect(
    "lists its environments, marks a suspended one, and its members",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.keepPending("usage");
        s.loaded("workspace", workspaceDetail);

        s.expect(HtmlLocator.role("heading", { name: "Acme" })).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "production" }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(Locator.text("k3v8q2x9m4ab")).toHaveCount(1);
        // Only staging is suspended, and it says so in its row, once.
        s.expect(Locator.attr("data-slot", "suspended")).toHaveCount(1);
        s.expect(Locator.attr("data-suspended", "")).toHaveText(
          /staging.*Suspended/,
        );
        s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
        // Its counts are its tables'; the header says when it was made.
        s.expect(Locator.text("members ·")).toBeAbsent();

        s.expect(
          HtmlLocator.role("link", { name: "mara@example.test" }),
        ).toHaveAttribute("href", "/people/usr_mara");
        s.expect(Locator.text("owner")).toExist();
        s.expect(Locator.text("member")).toExist();
        // Each member's marks: last active as nearly as it is known, and
        // the one an operator disabled.
        s.expect(
          HtmlLocator.role("columnheader", { name: "Last active" }),
        ).toExist();
        s.expect(Locator.text("Within the last day")).toHaveCount(1);
        s.expect(Locator.text("No session")).toHaveCount(1);
        s.expect(Locator.attr("data-slot", "disabled")).toHaveCount(1);
        s.expect(Locator.attr("data-disabled", "")).toHaveText(
          /jo@example.test.*Disabled/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Workspaces" }),
        ).toHaveAttribute("href", "/workspaces");
      }),
  );

  it.effect("says when it is gone, and when it could not be read", () =>
    Effect.gen(function* () {
      const gone = yield* open();
      gone.keepPending("usage");
      gone.loadFailed(
        "workspace",
        new Failure({ reason: "not-found", message: "Not here." }),
      );
      gone.expect(HtmlLocator.role("alert")).toHaveText(/No such workspace/);

      const failed = yield* open();

      failed.keepPending("usage");
      failed.loadFailed(
        "workspace",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);

      const empty = yield* open();

      empty.keepPending("usage");
      empty.loaded("workspace", {
        ...workspaceDetail,
        environments: [],
        members: [],
      });
      empty.expect(Locator.text("No environments")).toExist();
      empty.expect(Locator.text("No members")).toExist();
    }),
  );
});

describe("WorkspacePage, its usage", () => {
  const open = (window?: "24h" | "7d" | "30d") =>
    HtmlScene.make(WorkspacePageNoDeps, {
      route: AdminRoute.Workspace({
        params: { workspaceId },
        search: window === undefined ? {} : { window },
      }),
      now,
    });

  it.effect(
    "says what it did against the window before, and each environment's share",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("workspace", workspaceDetail);
        s.loaded("usage", workspaceUsageDetail());

        const usage = Locator.attr("data-slot", "usage");
        s.expect(usage).toHaveText(/^Usage/);
        // Nothing the week before: new, not a rise from nothing.
        s.expect(figure("Received")).toHaveText(/1,040.*New/);
        s.expect(figure("Share failed")).toHaveText("Share failed1.0%");
        s.expect(figure("Share failed")).toHaveAttribute(
          "title",
          "Of 1,040 settled",
        );
        s.expect(
          HtmlLocator.role("list", { name: "Deliveries per day" }),
        ).toExist();

        // Each environment's own numbers, in the table that was there.
        s.expect(rowWith("production")).toHaveText(
          /production.*1,000.*10.*48\.2 MB.*5m ago/,
        );
        // Staging counted nothing, and never reported.
        s.expect(rowWith("staging")).toHaveText(/staging.*0.*0.*—.*Never/);
      }),
  );

  it.effect(
    "lists a deleted environment that still has usage, and opens its usage",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("workspace", workspaceDetail);
        s.loaded("usage", workspaceUsageDetail());

        const deleted = Locator.attr("data-deleted", "");
        s.expect(deleted).toHaveCount(1);
        s.expect(deleted).toHaveText(/Deleted.*40.*Deleted 25 Nov 2026/);
        s.expect(
          Locator.inside(deleted, HtmlLocator.role("link")),
        ).toHaveAttribute("href", `/environments/${deletedEnvironmentId}`);
        // Why it is listed is its badge's, not a footnote's.
        s.expect(
          Locator.inside(deleted, Locator.attr("data-slot", "deleted")),
        ).toHaveAttribute(
          "title",
          "No longer in the directory; the ledger keeps its usage",
        );
        s.expect(Locator.text("deleted environment with usage")).toBeAbsent();
        expect(
          deletedEnvironments(
            workspaceDetail.environments,
            workspaceUsageDetail().environments,
          ).map((each) => each.environmentId),
        ).toEqual([deletedEnvironmentId]);
      }),
  );

  it.effect("keeps the window in the address", () =>
    Effect.gen(function* () {
      const s = yield* open("30d");
      s.loaded("workspace", workspaceDetail);
      s.keepPending("usage");
      s.expect(HtmlLocator.role("link", { name: "30d" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(HtmlLocator.role("link", { name: "24h" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}?window=24h`,
      );
      s.expect(HtmlLocator.role("link", { name: "7d" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}`,
      );
      s.expect(
        HtmlLocator.role("columnheader", { name: "Received, 30d" }),
      ).toExist();
    }),
  );

  it.effect(
    "shows the directory's part when its usage cannot be read, with a way to try again",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("workspace", workspaceDetail);
        s.loadFailed("usage", unreachable);

        s.expect(
          HtmlLocator.role("link", { name: "production" }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(
          HtmlLocator.role("link", { name: "mara@example.test" }),
        ).toExist();
        s.expect(Locator.attr("data-slot", "usage-unread")).toExist();
        s.expect(rowWith("production")).toHaveText(/production.*—/);
        s.click(HtmlLocator.role("button", { name: "Try again" })).expectExact(
          ReadWorkspaceUsageAgain,
        );
        s.resolve(ReadWorkspaceUsageAgain, Component.noop);

        const story = yield* Story.make(WorkspacePageNoDeps, {
          route: AdminRoute.Workspace({ params: { workspaceId } }),
          now,
        });
        story.keepPending("workspace");
        story.keepPending("usage");
        story
          .send(WorkspacePageMessage.ClickedRetryUsage())
          .expectExact(ReadWorkspaceUsageAgain);
        story.resolve(ReadWorkspaceUsageAgain, Component.noop);
      }),
  );

  it.effect("while its usage loads, the rest is there", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("workspace", workspaceDetail);
      s.keepPending("usage");
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "usage"),
          Locator.text("Loading…"),
        ),
      ).toExist();
      s.expect(HtmlLocator.role("link", { name: "production" })).toExist();
      s.expect(Locator.attr("data-deleted", "")).toBeAbsent();
    }),
  );
});
