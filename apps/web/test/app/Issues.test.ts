/**
 * Issues in the dashboard: the words they are said in, the Issues list and
 * the panel beside it, and acknowledging and resolving one, which reads
 * nothing itself while the page is Live.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Query, Router } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Failure } from "../../src/app/services/Failure.ts";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import * as Issues from "../../src/app/domain/Issues.ts";
import type { Freshness } from "../../src/app/domain/WatchRules.ts";
import {
  AcknowledgeIssue,
  IssuesPageMessage,
  IssuesPageNoDeps,
  listArgs,
  ResolveIssue,
} from "../../src/app/pages/issues/IssuesPage.ts";
import { GetIssue } from "../../src/app/queries/GetIssue.ts";
import { ListIssues } from "../../src/app/queries/ListIssues.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  alertsView,
  noAlerts,
  deliveryId,
  environmentId,
  issue,
  issues,
  now,
  requestId,
} from "./fixtures.ts";
import { chip } from "../ui/chips.ts";

describe("issues in words", () => {
  test("a kind as the timeline says an answer", () => {
    expect(
      ["503", "404", "599", "timeout", "unreachable"].map(Issues.kindLabel),
    ).toEqual([
      "503 Service Unavailable",
      "404 Not Found",
      "599",
      "Timed out",
      "Could not connect",
    ]);
  });

  test("the last failure in a sentence", () => {
    expect(
      [
        { _tag: "Responded", status: 503 } as const,
        { _tag: "TimedOut", afterMillis: 30_000 } as const,
        { _tag: "Unreachable", reason: "connection refused" } as const,
      ].map(Issues.failureText),
    ).toEqual([
      "503 Service Unavailable",
      "Timed out after 30.0 s",
      "Could not connect: connection refused",
    ]);
  });

  test("a banner opens a destination's open issue before its acknowledged one", () => {
    const listed = [
      issue(3, { kind: "timeout", state: "acknowledged" }),
      issue(2),
      issue(1, { state: "resolved" }),
      issue(4, { destination: "app" }),
    ];
    expect(Issues.issueFor(listed, "billing")?.id).toBe(issue(2).id);
    expect(Issues.issueFor([listed[0]!, listed[2]!], "billing")?.state).toBe(
      "acknowledged",
    );
    expect(Issues.issueFor([listed[2]!], "billing")).toBeUndefined();
    expect(Issues.issueFor(listed, "audit")).toBeUndefined();
  });

  test("the badge: nothing for none, the count, and 100+ past the cap", () => {
    expect(Issues.badgeText({ count: 0, more: false })).toBeUndefined();
    expect(Issues.badgeText({ count: 3, more: false })).toBe("3");
    expect(Issues.badgeText({ count: 100, more: true })).toBe("100+");
  });

  test("what the list asks for: live when the address says nothing, all as none", () => {
    const route = (
      search: NonNullable<Parameters<typeof AppRoute.Issues>[0]["search"]>,
    ) => AppRoute.Issues({ params: { environmentId }, search });
    expect(AppRoute.Issues({ params: { environmentId } }).search.state).toBe(
      "live",
    );
    expect(listArgs(route({ state: "all" })).state).toBeUndefined();
    expect(listArgs(route({ state: "resolved" })).state).toBe("resolved");
    // The issue open beside it is not part of what the list reads.
    expect(listArgs(route({ issue: issue(1).id }))).toEqual({
      environmentId,
      state: "live",
      before: undefined,
    });
  });
});

const route = (
  search: NonNullable<Parameters<typeof AppRoute.Issues>[0]["search"]> = {},
) => AppRoute.Issues({ params: { environmentId }, search });

const props = (
  search: Parameters<typeof route>[0] = {},
  freshness: Freshness = "live",
) => ({ route: route(search), now, freshness, workspaceId: null });

describe("IssuesPage", () => {
  it.effect(
    "lists each issue: its state, destination, kind in words, counts and when",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(IssuesPageNoDeps, props());
        s.expect(Locator.text("Loading…")).toExist();
        // Nothing of alerts is said until they are read.
        s.expect(Locator.attr("data-slot", "alerts-line")).toBeAbsent();
        s.loaded("alerts", noAlerts);
        s.expect(Locator.attr("data-slot", "alerts-line")).toHaveText(
          "Set up alerts",
        );
        s.expect(
          HtmlLocator.role("link", { name: "Set up alerts" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/settings?section=alerts`,
        );
        s.loaded(
          "page",
          issues(
            issue(2, {
              destination: "audit",
              kind: "timeout",
              state: "acknowledged",
              attemptsFailed: 12,
              deliveriesAffected: 4,
            }),
            issue(1),
          ),
        );

        s.expect(HtmlLocator.role("row")).toHaveCount(3);
        s.expect(Locator.text("503 Service Unavailable")).toExist();
        s.expect(Locator.text("Timed out")).toExist();
        s.expect(Locator.text("Acknowledged")).toExist();
        s.expect(Locator.text("12")).toExist();
        s.expect(Locator.text("2m ago")).toHaveCount(2);
        s.expect(
          HtmlLocator.role("link", {
            name: "open issue: billing, 503 Service Unavailable",
          }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/issues?issue=${issue(1).id}`,
        );
        expect(chip(s, "state")).toMatchObject({
          value: "live",
          defaultValue: "live",
        });
      }),
  );

  it.effect("says when there is nothing open, and when nothing matches", () =>
    Effect.gen(function* () {
      const none = yield* HtmlScene.make(IssuesPageNoDeps, props());
      none.loaded("alerts", noAlerts).loaded("page", issues());
      none.expect(Locator.text("No open issues")).toExist();

      const resolved = yield* HtmlScene.make(
        IssuesPageNoDeps,
        props({ state: "resolved" }),
      );
      resolved.loaded("alerts", noAlerts).loaded("page", issues());
      resolved.expect(Locator.text("No issues match")).toExist();
    }),
  );

  it.effect("a state picked starts the list again from its newest page", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        IssuesPageNoDeps,
        props({ before: issue(9).id }),
      );
      s.loaded("alerts", noAlerts).loaded("page", issues());
      s.childEmit(
        Filter,
        "state",
        FilterEvents.Picked({ value: "resolved" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { state: "resolved", before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect(
    "the panel says how an open issue stands, its last response, and where to look",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          IssuesPageNoDeps,
          props({ issue: issue(1).id }),
        );
        s.loaded("alerts", noAlerts)
          .loaded("page", issues(issue(1)))
          .loaded("issue", issue(1));

        const panel = HtmlLocator.role("complementary", { name: "The issue" });
        s.expect(panel).toExist();
        s.expect(
          HtmlLocator.role("heading", {
            name: "billing: 503 Service Unavailable",
          }),
        ).toExist();
        // Its state is a badge; when it resolves is the badge's tooltip.
        s.expect(Locator.attr("data-slot", "issue-state")).toHaveText("Open");
        s.expect(Locator.text("It is resolved when")).toBeAbsent();
        s.expect(Locator.text("Answered", { exact: false })).toBeAbsent();
        s.expect(HtmlLocator.role("button", { name: "Acknowledge" })).toExist();
        s.expect(HtmlLocator.role("button", { name: "Resolve" })).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "View deliveries" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?destination=billing`,
        );
        // The last response, and when, is the link to its request: no
        // button of its own, and no "Last seen" row beside it.
        s.expect(Locator.attr("data-slot", "issue-request")).toHaveText(
          "503 Service Unavailable · 2m ago",
        );
        s.expect(Locator.attr("data-slot", "issue-request")).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?request=${requestId(1)}`,
        );
        s.expect(Locator.text("Last seen")).toHaveCount(1);
      }),
  );

  it.effect(
    "an acknowledged issue can still be resolved; a resolved one says what resolved it, and offers nothing",
    () =>
      Effect.gen(function* () {
        const seen = issue(1, {
          state: "acknowledged",
          acknowledged: {
            at: DateTime.makeUnsafe("2026-11-27T11:59:00Z"),
            by: "key_1",
          },
        });
        const a = yield* HtmlScene.make(
          IssuesPageNoDeps,
          props({ issue: seen.id }),
        );
        a.loaded("alerts", noAlerts)
          .loaded("page", issues(seen))
          .loaded("issue", seen);
        a.expect(Locator.attr("data-slot", "issue-state")).toHaveText(
          "Acknowledged",
        );
        a.expect(Locator.text("1m ago with an API key")).toExist();
        a.expect(
          HtmlLocator.role("button", { name: "Acknowledge" }),
        ).toBeAbsent();
        a.expect(HtmlLocator.role("button", { name: "Resolve" })).toExist();

        const resolved = issue(1, {
          state: "resolved",
          resolved: {
            _tag: "Delivered",
            at: DateTime.makeUnsafe("2026-11-27T11:59:30Z"),
            deliveryId: deliveryId(5),
            requestId: requestId(5),
            attemptId: issue(5).last.attemptId,
          },
        });
        const r = yield* HtmlScene.make(
          IssuesPageNoDeps,
          props({ state: "resolved", issue: resolved.id }),
        );
        r.loaded("alerts", noAlerts)
          .loaded("page", issues(resolved))
          .loaded("issue", resolved);
        r.expect(Locator.attr("data-slot", "issue-state")).toHaveText(
          "Resolved",
        );
        r.expect(Locator.text("30s ago · a delivery succeeded")).toExist();
        r.expect(HtmlLocator.role("button", { name: "Resolve" })).toBeAbsent();
        r.expect(
          HtmlLocator.role("button", { name: "Acknowledge" }),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "acknowledging while Live reads nothing itself; resolving while polling reads the issues",
    () =>
      Effect.gen(function* () {
        const page = listArgs(route());
        const one = { environmentId, issueId: issue(1).id };

        const live = yield* Story.make(
          IssuesPageNoDeps,
          props({ issue: issue(1).id }),
        );
        live
          .loaded("alerts", noAlerts)
          .loaded("page", issues(issue(1)))
          .loaded("issue", issue(1));
        live
          .send(IssuesPageMessage.ClickedAcknowledge({ issueId: issue(1).id }))
          .expectExact(AcknowledgeIssue);
        const acknowledging = live.pending[0]!.command;
        expect(acknowledging.args).toEqual({ ...one, pushed: true });
        expect(Query.invalidatesEntry(acknowledging, ListIssues, page)).toBe(
          false,
        );
        live.resolve(
          AcknowledgeIssue,
          IssuesPageMessage.ChangedIssue({ issueId: issue(1).id }),
        );

        const polling = yield* Story.make(
          IssuesPageNoDeps,
          props({ issue: issue(1).id }, "polling"),
        );
        polling
          .loaded("alerts", noAlerts)
          .loaded("page", issues(issue(1)))
          .loaded("issue", issue(1));
        polling
          .send(IssuesPageMessage.ClickedResolve({ issueId: issue(1).id }))
          .expectExact(ResolveIssue);
        const resolving = polling.pending[0]!.command;
        expect(resolving.args).toEqual({ ...one, pushed: false });
        expect(Query.invalidatesEntry(resolving, ListIssues, page)).toBe(true);
        expect(Query.invalidatesEntry(resolving, GetIssue, one)).toBe(true);
        polling.resolve(
          ResolveIssue,
          IssuesPageMessage.ChangedIssue({ issueId: issue(1).id }),
        );
      }),
  );

  it.effect("a change that fails says why, beside the issue", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        IssuesPageNoDeps,
        props({ issue: issue(1).id }),
      );
      s.loaded("alerts", noAlerts)
        .loaded("page", issues(issue(1)))
        .loaded("issue", issue(1));
      const resolve = HtmlLocator.role("button", { name: "Resolve" });
      s.click(resolve).expectExact(ResolveIssue);
      s.expect(
        HtmlLocator.role("button", { name: "Resolving…" }),
      ).toHaveAttribute("data-loading");
      s.resolve(
        ResolveIssue,
        IssuesPageMessage.FailedChange({
          issueId: issue(1).id,
          message: "Durablehooks could not be reached. Try again.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Durablehooks could not be reached. Try again.",
      );
    }),
  );

  it.effect(
    "with focus in the list, J moves the panel to the next row, and Esc closes it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          IssuesPageNoDeps,
          props({ issue: issue(2).id }),
        );
        s.loaded("alerts", noAlerts)
          .loaded("page", issues(issue(2), issue(1)))
          .loaded("issue", issue(2));
        const asked = () => s.pending.map((each) => each.command.name);

        // Nothing listens for a letter until focus is in the list.
        expect(() => s.fireDocument("keydown", { key: "j" })).toThrow();
        s.fire(Locator.tag("table"), "focusin", { within: false });
        s.fireDocument("keydown", { key: "j" }).expectDefaultPrevented();
        expect(asked()).toEqual([
          HtmlCommand.Focus.name,
          "@effect/ui/Router/PatchSearch",
        ]);
        expect(s.pending[1]?.command.args).toMatchObject({
          patch: { issue: issue(1).id },
          history: "replace",
        });
        s.resolve(HtmlCommand.Focus, { found: true });
        s.resolve(Router.PatchSearch, "navigated");

        s.fireDocument("keydown", { key: "Escape" });
        expect(asked()).toEqual([
          "@effect/ui/Router/PatchSearch",
          HtmlCommand.Focus.name,
        ]);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { issue: undefined },
          history: "push",
        });
        s.resolve(Router.PatchSearch, "navigated");
        s.resolve(HtmlCommand.Focus, { found: true });
      }),
  );
});

describe("IssuesPage's alerts line", () => {
  it.effect("says who is told, and says nothing when it cannot be read", () =>
    Effect.gen(function* () {
      const on = yield* HtmlScene.make(IssuesPageNoDeps, props());
      on.loaded(
        "alerts",
        alertsView({
          mail: true,
          webhook: {
            host: "hooks.slack.com",
            lastFour: "WXYZ",
            setAt: now,
            setBy: "user_1",
          },
        }),
      ).loaded("page", issues());
      on.expect(Locator.attr("data-slot", "alerts-line")).toHaveText(
        "Alerts on",
      );
      on.expect(Locator.attr("data-slot", "alerts-line")).toHaveAttribute(
        "title",
        "Alerts go to the members by mail and to hooks.slack.com",
      );

      const failed = yield* HtmlScene.make(IssuesPageNoDeps, props());
      failed
        .loadFailed(
          "alerts",
          new Failure({ reason: "unreachable", message: "Try again." }),
        )
        .loaded("page", issues());
      failed.expect(Locator.attr("data-slot", "alerts-line")).toBeAbsent();
      failed.expect(Locator.text("No open issues")).toExist();
    }),
  );
});
