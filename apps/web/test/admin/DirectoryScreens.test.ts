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
import { WorkspacePageNoDeps } from "../../src/admin/pages/workspaces/WorkspacePage.ts";
import {
  WorkspacesPageMessage,
  WorkspacesPageNoDeps,
} from "../../src/admin/pages/workspaces/WorkspacesPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import {
  environmentId,
  now,
  workspace,
  workspaceDetail,
  workspaceId,
} from "./fixtures.ts";

const list = (search: { name?: string; before?: WorkspaceId } = {}) =>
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

      s.expect(HtmlLocator.role("row")).toHaveCount(3);
      s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}`,
      );
      // On a phone the counts go under the name.
      s.expect(Locator.text("2 members · 2 environments")).toExist();
      s.expect(Locator.text("1 member · 1 environment")).toExist();
      s.expect(Locator.text("7d ago")).toExist();
      s.expect(Locator.text("1 Oct 2026")).toExist();
    }),
  );

  it.effect("narrows by a fragment of the name, in the address", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("page", { items: [workspace], next: null });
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
        .expect(HtmlLocator.role("link", { name: "Clear" }))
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
        s.loaded("workspace", workspaceDetail);

        s.expect(HtmlLocator.role("heading", { name: "Acme" })).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "production" }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(Locator.text("k3v8q2x9m4ab")).toHaveCount(2);
        // Only staging is suspended, and it says so in its row.
        s.expect(Locator.attr("data-slot", "suspended")).toHaveCount(1);
        s.expect(Locator.attr("data-suspended", "")).toHaveText(
          /staging.*Suspended/,
        );
        s.expect(Locator.text("1 environment is suspended")).toExist();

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
        s.expect(Locator.text("Within the last day")).toHaveCount(2);
        s.expect(Locator.text("No session")).toHaveCount(2);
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
      gone.loadFailed(
        "workspace",
        new Failure({ reason: "not-found", message: "Not here." }),
      );
      gone.expect(HtmlLocator.role("alert")).toHaveText(/No such workspace/);

      const failed = yield* open();
      failed.loadFailed(
        "workspace",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);

      const empty = yield* open();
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
