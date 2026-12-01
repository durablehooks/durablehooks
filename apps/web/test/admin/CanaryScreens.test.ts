/**
 * The Canary screens: the status page in each state a report can be in,
 * how its list of events is narrowed and paged, running the canary from
 * it, one event and its steps, and the sentences they are written with.
 * Each is given what its queries would have had.
 */
import { describe, expect } from "bun:test";
import {
  CanaryEvent,
  CanaryRun,
  CanaryRunEvent,
  CanaryTarget,
} from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { Component, Router } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import * as Canary from "../../src/admin/domain/Canary.ts";
import {
  CanaryEventPage,
  CanaryEventPageEvents,
  CanaryEventPageNoDeps,
  headline,
} from "../../src/admin/pages/canary/CanaryEventPage.ts";
import {
  CanaryPageMessage,
  CanaryPageNoDeps,
  RunCanary,
} from "../../src/admin/pages/canary/CanaryPage.ts";
import { ReadCanaryAgain } from "../../src/admin/pages/canary/CanaryShared.ts";
import { CanaryTag, LogTag } from "../../src/admin/queries/tags.ts";
import { AdminRoute, type CanaryListVerdict } from "../../src/admin/routes.ts";
import * as Failure from "../../src/admin/services/Failure.ts";
import { chip, chipLabels, choicesOf } from "../ui/chips.ts";
import {
  allRight,
  eventId,
  hours,
  openEvent,
  reading,
  report,
  retry,
  rightEvent,
  scenario,
  summary,
  wrongEvent,
  wrongHour,
} from "./canary.ts";
import { environmentId, figure, now } from "./fixtures.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const list = (
  search: {
    scenario?: string;
    verdict?: CanaryListVerdict;
    before?: ReturnType<typeof eventId>;
    event?: ReturnType<typeof eventId>;
  } = {},
) =>
  HtmlScene.make(CanaryPageNoDeps, {
    route: AdminRoute.Canary({ search }),
    now,
  });

const unreadable = (reason: "unreachable" | "refused" | "unreadable") =>
  Failure.from({ _tag: "CanaryUnreadable", reason, message: "upstream 401" });

describe("CanaryPage", () => {
  it.effect("says every scenario is right, and who the canary is", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("report", reading(allRight()));
      s.loaded("events", { events: [], next: null });

      s.expect(Locator.attr("data-slot", "canary-verdict")).toHaveText(
        "All 2 scenarios right",
      );
      // Where it sends; whose customer it is, for a pointer that rests on it.
      s.expect(Locator.attr("data-slot", "canary-target")).toHaveText(
        /^Sends to env_/,
      );
      s.expect(Locator.attr("data-slot", "canary-target")).toHaveAttribute(
        "title",
        "A customer of https://api.durablehooks.test",
      );
      s.expect(
        HtmlLocator.role("link", { name: environmentId }),
      ).toHaveAttribute("href", `/environments/${environmentId}`);
      s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
        /Last run 40s ago · last checked 1m ago/,
      );
      s.expect(Locator.attr("data-slot", "canary-quiet")).toBeAbsent();
      s.expect(Locator.attr("data-marked", "")).toBeAbsent();

      // The default list is the wrong ones, and there are none.
      expect(s.queryInfo.find((info) => info.name === "events")?.args).toEqual({
        scenario: undefined,
        verdict: "wrong",
        before: undefined,
      });
      s.expect(Locator.text("Nothing is wrong.")).toExist();
    }),
  );

  it.effect(
    "marks a scenario with a wrong event, hour by hour, and lists the wrong events",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("report", reading(report()));
        s.loaded("events", {
          events: [
            summary(1),
            summary(2, {
              sentAt: at("2026-11-27T10:00:00Z"),
              finding: "Attempt 2 arrived before its wait",
            }),
          ],
          next: null,
        });

        s.expect(Locator.attr("data-slot", "canary-verdict")).toHaveText(
          "1 of 2 scenarios wrong",
        );

        // The totals, a label and a value each, and what a repeat is for a
        // pointer that rests on it.
        s.expect(Locator.attr("data-slot", "stat-value")).toHaveCount(6);
        s.expect(figure("Sent, 24h")).toHaveText(/13,440$/);
        s.expect(figure("Open")).toHaveText(/^Open\d+$/);
        s.expect(figure("Repeats")).toHaveAttribute(
          "title",
          "Not wrong: delivery is at least once",
        );
        s.expect(figure("Median first attempt")).toHaveText(
          "Median first attempt212 msp99 812 ms",
        );

        // Only retry's row, and the two wrong events, are marked.
        const rows = Locator.attr("data-marked", "");
        s.expect(rows).toHaveCount(3);
        s.expect(HtmlLocator.role("row", { name: /^retry/ })).toHaveAttribute(
          "data-marked",
          "",
        );

        // Retry's strip: 24 hours, one wrong, one with nothing sent.
        const strip = HtmlLocator.role("list", {
          name: "retry, hour by hour over the last 24 hours",
        });
        s.expect(strip).toExist();
        s.expect(Locator.attr("data-tone", "marked")).toHaveCount(1);
        s.expect(Locator.attr("data-tone", "empty")).toHaveCount(1);
        s.expect(
          HtmlLocator.role("listitem", {
            name: "10:00 to 11:00 UTC: 60 sent, 57 right, 0 open, 3 wrong",
          }),
        ).toHaveAttribute("data-tone", "marked");
        s.expect(
          HtmlLocator.role("listitem", {
            name: "12:00 to 13:00 UTC: nothing sent",
          }),
        ).toHaveAttribute("data-tone", "empty");
        // Open is not wrong: the last hour is quiet.
        s.expect(
          HtmlLocator.role("listitem", {
            name: "11:00 to 12:00 UTC: 60 sent, 54 right, 6 open, 0 wrong",
          }),
        ).toHaveAttribute("data-tone", "quiet");

        // A scenario's name narrows the list to it.
        s.expect(
          Locator.inside(
            HtmlLocator.role("table"),
            HtmlLocator.role("link", { name: "retry" }),
          ),
        ).toHaveAttribute("href", "/canary?scenario=retry");

        // The wrong events, each opening beside the list.
        s.expect(HtmlLocator.role("link", { name: "1h ago" })).toHaveAttribute(
          "href",
          `/canary?event=${eventId(1)}`,
        );
        s.expect(Locator.text("Attempt 3 arrived 94 s late")).toExist();
        s.expect(Locator.text("Attempt 2 arrived before its wait")).toExist();
        s.expect(Locator.attr("data-verdict", "wrong")).toHaveCount(2);
      }),
  );

  it.effect(
    "warns that a canary that has not checked lately may have stopped",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded(
          "report",
          reading(report({ lastCheckedAt: at("2026-11-27T11:50:00Z") })),
        );
        s.loaded("events", { events: [], next: null });

        // When it last checked is the summary's, said once, under it.
        const warning = Locator.attr("data-slot", "canary-quiet");
        s.expect(warning).toHaveText("The canary may have stopped");
        s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
          /last checked 10m ago/,
        );
      }),
  );

  it.effect("does not take a canary nobody has run lately for stopped", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded(
        "report",
        reading(report({ lastSentAt: at("2026-11-25T12:00:00Z") })),
      );
      s.loaded("events", { events: [], next: null });

      s.expect(Locator.attr("data-slot", "canary-quiet")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
        /Last run 2d ago · last checked 1m ago/,
      );
    }),
  );

  it.effect("warns when the canary has never checked, nor been run", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded(
        "report",
        reading(
          report({ lastSentAt: null, lastCheckedAt: null, scenarios: [] }),
        ),
      );
      s.loaded("events", { events: [], next: null });

      s.expect(Locator.attr("data-slot", "canary-quiet")).toHaveText(
        "The canary may have stopped",
      );
      s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
        /Nobody has run it yet · last checked never/,
      );
      s.expect(Locator.attr("data-slot", "canary-verdict")).toHaveText(
        "No scenarios yet",
      );
    }),
  );

  it.effect(
    "explains a canary to a deployment without one, and lists nothing",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("report", reading(null));

        const none = Locator.attr("data-slot", "no-canary");
        s.expect(none).toHaveText(/^No canary/);
        s.expect(none).toHaveText(/DURABLEHOOKS_CANARY_URL/);
        s.expect(none).toHaveText(/DURABLEHOOKS_CANARY_TOKEN/);
        s.expect(HtmlLocator.role("heading", { name: "Events" })).toBeAbsent();
        expect(
          s.queryInfo.find((info) => info.name === "events")?.args,
        ).toBeUndefined();
      }),
  );

  it.effect(
    "says why the canary could not be read, with a retry only where it helps",
    () =>
      Effect.gen(function* () {
        const down = yield* list();
        down.loadFailed("report", unreadable("unreachable"));
        down
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            /This could not be loaded.*The canary did not answer, which says nothing of the service\./,
          );
        down
          .click(HtmlLocator.role("button", { name: "Try again" }))
          .expectExact(ReadCanaryAgain);
        expect(down.pending[0]?.command.invalidates).toEqual([CanaryTag]);
        down.resolve(ReadCanaryAgain, Component.noop);
        // Nothing is listed without a report.
        expect(
          down.queryInfo.find((info) => info.name === "events")?.args,
        ).toBeUndefined();

        const refused = yield* list();
        refused.loadFailed("report", unreadable("refused"));
        refused
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            /This could not be read.*refused the control plane's token.*DURABLEHOOKS_CANARY_TOKEN/,
          );
        refused
          .expect(HtmlLocator.role("button", { name: "Try again" }))
          .toBeAbsent();

        const ahead = yield* list();
        ahead.loadFailed("report", unreadable("unreadable"));
        ahead
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            /This could not be read.*report cannot be read here: one of the two is behind/,
          );
        ahead
          .expect(HtmlLocator.role("button", { name: "Try again" }))
          .toBeAbsent();
      }),
  );

  it.effect("retries the list alone when only it could not be read", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(CanaryPageNoDeps, {
        route: AdminRoute.Canary({ search: {} }),
        now,
      });
      story.loaded("report", reading(report()));
      story.loadFailed("events", unreadable("unreachable"));
      story.send(CanaryPageMessage.ClickedRetry()).expectExact(ReadCanaryAgain);
      story.resolve(ReadCanaryAgain, Component.noop);
    }),
  );

  it.effect("narrows by verdict and scenario in the address", () =>
    Effect.gen(function* () {
      const s = yield* list({ scenario: "retry" });
      s.loaded("report", reading(report()));
      s.loaded("events", { events: [summary(1)], next: null });

      s.expect(HtmlLocator.role("group", { name: "Filters" })).toExist();
      expect(chipLabels(s)).toEqual(["Verdict", "Scenario"]);
      // Wrong is the list's default, so its chip is quiet at it.
      expect(chip(s, "verdict")).toMatchObject({
        value: "wrong",
        defaultValue: "wrong",
      });
      expect(choicesOf(chip(s, "verdict"))).toEqual([
        "Wrong",
        "Open",
        "Right",
        "All",
      ]);
      expect(chip(s, "scenario")?.value).toBe("retry");
      expect(choicesOf(chip(s, "scenario"))[0]).toBe("Every scenario");
      expect(choicesOf(chip(s, "scenario"))).toContain("steady");

      // A verdict picked lists from the newest; the default leaves the address.
      s.childEmit(
        Filter,
        "verdict",
        FilterEvents.Picked({ value: "open" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { verdict: "open", before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
      s.childEmit(
        Filter,
        "verdict",
        FilterEvents.Picked({ value: "wrong" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { verdict: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
      s.childEmit(
        Filter,
        "scenario",
        FilterEvents.Picked({ value: "" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { scenario: undefined, before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
      expect(s.queryInfo.find((info) => info.name === "events")?.args).toEqual({
        scenario: "retry",
        verdict: "wrong",
        before: undefined,
      });

      // Everything, of every scenario: nothing is asked of the verdict.
      const every = yield* list({ verdict: "all" });
      every.loaded("report", reading(report()));
      every.loaded("events", { events: [], next: null });
      expect(
        every.queryInfo.find((info) => info.name === "events")?.args,
      ).toEqual({ scenario: undefined, verdict: undefined, before: undefined });
      every.expect(Locator.text("No events.")).toExist();
      every
        .expect(
          Locator.inside(
            HtmlLocator.role("table"),
            HtmlLocator.role("link", { name: "steady" }),
          ),
        )
        .toHaveAttribute("href", "/canary?scenario=steady&verdict=all");

      const open = yield* list({ verdict: "open", scenario: "steady" });
      open.loaded("report", reading(report()));
      open.loaded("events", { events: [], next: null });
      open.expect(Locator.text("Nothing is open.")).toExist();
    }),
  );

  it.effect("pages back by the event the page ended on", () =>
    Effect.gen(function* () {
      const s = yield* list({ verdict: "all" });
      s.loaded("report", reading(report()));
      s.loaded("events", { events: [summary(5)], next: eventId(5) });
      s.expect(HtmlLocator.role("link", { name: "Older" })).toHaveAttribute(
        "href",
        `/canary?verdict=all&before=${eventId(5)}`,
      );

      const back = yield* list({ verdict: "all", before: eventId(5) });
      back.loaded("report", reading(report()));
      back.loaded("events", { events: [summary(6)], next: null });
      expect(
        back.queryInfo.find((info) => info.name === "events")?.args,
      ).toEqual({
        scenario: undefined,
        verdict: undefined,
        before: eventId(5),
      });
      back.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();
      back
        .expect(HtmlLocator.role("link", { name: "Newest" }))
        .toHaveAttribute("href", "/canary?verdict=all");

      // An older page that comes back empty still leads back to the newest.
      const empty = yield* list({ verdict: "all", before: eventId(6) });
      empty.loaded("report", reading(report()));
      empty.loaded("events", { events: [], next: null });
      empty.expect(Locator.text("Nothing older")).toExist();
      empty
        .expect(HtmlLocator.role("link", { name: "Newest" }))
        .toHaveAttribute("href", "/canary?verdict=all");
      empty.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();

      // The newest page, empty, has no way back to offer.
      const none = yield* list({ verdict: "all" });
      none.loaded("report", reading(report()));
      none.loaded("events", { events: [], next: null });
      none.expect(HtmlLocator.role("link", { name: "Newest" })).toBeAbsent();
    }),
  );

  it.effect("shows the environment as text when it is not one", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded(
        "report",
        reading(
          report({
            target: new CanaryTarget({
              api: "https://api.durablehooks.test",
              environmentId: "acme-canary",
            }),
          }),
        ),
      );
      s.loaded("events", { events: [], next: null });
      s.expect(Locator.attr("data-slot", "canary-target")).toHaveText(
        "Sends to acme-canary",
      );
      s.expect(HtmlLocator.role("link", { name: "acme-canary" })).toBeAbsent();
    }),
  );
});

describe("CanaryPage, running the canary", () => {
  const roundButton = HtmlLocator.role("button", {
    name: "Run every scenario",
  });
  const sendRetry = HtmlLocator.role("button", {
    name: "Send one event of retry",
  });

  const sent = (unsent: string | null = null) =>
    new CanaryRun({
      sentAt: now,
      events: [
        new CanaryRunEvent({ id: eventId(7), scenario: "steady" }),
        new CanaryRunEvent({ id: eventId(8), scenario: "retry" }),
      ],
      unsent,
    });

  it.effect(
    "runs every scenario from the top, and says what was sent, each event linked",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("report", reading(report()));
        s.loaded("events", { events: [], next: null });

        s.expect(roundButton).toBeDisabled(false);
        s.expect(sendRetry).toBeDisabled(false);
        s.expect(
          HtmlLocator.role("button", { name: "Send one event of steady" }),
        ).toExist();
        s.expect(Locator.attr("data-slot", "canary-run")).toBeAbsent();

        s.click(roundButton).expectExact(RunCanary);
        // A round names no scenario; nothing is asked first, and the log
        // and the canary are read again after.
        expect(s.pending[0]?.command.args).toEqual({});
        expect(s.pending[0]?.command.invalidates).toEqual([CanaryTag, LogTag]);
        s.expect(Locator.text("Running…")).toExist();
        s.expect(sendRetry).toBeDisabled();

        s.resolve(
          RunCanary,
          CanaryPageMessage.SucceededRun({
            run: sent(
              "Acme could not start sending timeout within its fetch budget or in time.",
            ),
          }),
        );
        const outcome = Locator.attr("data-slot", "canary-run");
        s.expect(outcome).toHaveText(/^Sent 2 events: steady, retry/);
        s.expect(
          Locator.inside(outcome, HtmlLocator.role("link", { name: "retry" })),
        ).toHaveAttribute("href", `/canary/events/${eventId(8)}`);
        s.expect(
          Locator.inside(outcome, HtmlLocator.role("link", { name: "steady" })),
        ).toHaveAttribute("href", `/canary/events/${eventId(7)}`);
        s.expect(Locator.attr("data-slot", "canary-unsent")).toHaveText(
          "Acme could not start sending timeout within its fetch budget or in time.",
        );
        // Ready for the next.
        s.expect(roundButton).toBeDisabled(false);
        s.expect(sendRetry).toBeDisabled(false);
      }),
  );

  it.effect("sends one of a scenario from its row", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(CanaryPageNoDeps, {
        route: AdminRoute.Canary({ search: {} }),
        now,
      });
      story.loaded("report", reading(report()));
      story.loaded("events", { events: [], next: null });

      story
        .send(CanaryPageMessage.ClickedSendOne({ scenario: "retry" }))
        .expectExact(RunCanary);
      expect(story.pending[0]?.command.args).toEqual({ scenarios: ["retry"] });
      expect(story.model.asked).toEqual({ scenario: "retry" });
      expect(story.model.running).toBe(true);
      // One run at a time.
      story.keepPending(RunCanary);
      story.send(CanaryPageMessage.ClickedRunEvery()).expectExact(RunCanary);
      story
        .send(CanaryPageMessage.ClickedSendOne({ scenario: "steady" }))
        .expectExact(RunCanary);
      expect(story.model.asked).toEqual({ scenario: "retry" });
      expect(story.model.running).toBe(true);
      story.resolve(
        RunCanary,
        CanaryPageMessage.SucceededRun({
          run: new CanaryRun({
            sentAt: now,
            events: [new CanaryRunEvent({ id: eventId(9), scenario: "retry" })],
            unsent: null,
          }),
        }),
      );
      expect(story.model.running).toBe(false);
      expect(story.model.sent?.events).toHaveLength(1);
    }),
  );

  it.effect("shows which row is sending, and says why a run failed", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded("report", reading(report()));
      s.loaded("events", { events: [], next: null });

      s.click(sendRetry).expectExact(RunCanary);
      s.expect(Locator.text("Sending…")).toExist();
      s.expect(roundButton).toBeDisabled();

      const refusal = Failure.fromRun({
        _tag: "CanaryUnknownScenario",
        scenarios: ["retry"],
        message: 'Acme has no scenario named "retry", so it sent nothing.',
      });
      s.resolve(
        RunCanary,
        CanaryPageMessage.FailedRun({ message: refusal.message }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        'Acme has no scenario named "retry", so it sent nothing.',
      );
      s.expect(Locator.text("Sending…")).toBeAbsent();
      s.expect(sendRetry).toBeDisabled(false);
    }),
  );

  it.effect("has nothing to run without a canary, or before it is read", () =>
    Effect.gen(function* () {
      const none = yield* list();
      none.loaded("report", reading(null));
      none.expect(roundButton).toBeDisabled();
      none.expect(sendRetry).toBeAbsent();

      const unread = yield* list();
      unread.expect(roundButton).toBeDisabled();
      unread.keepPending("report");

      const story = yield* Story.make(CanaryPageNoDeps, {
        route: AdminRoute.Canary({ search: {} }),
        now,
      });
      story.loaded("report", reading(null));
      story.send(CanaryPageMessage.ClickedRunEvery()).expectNone();
      story
        .send(CanaryPageMessage.ClickedSendOne({ scenario: "retry" }))
        .expectNone();
    }),
  );
});

describe("CanaryEventPage", () => {
  const open = (id = eventId(1)) =>
    HtmlScene.make(CanaryEventPageNoDeps, {
      route: AdminRoute.CanaryEvent({ params: { eventId: id } }),
      now,
      layout: "page",
    });

  it.effect(
    "heads a wrong event with its finding, and marks the wrong step",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("report", reading(report()));
        s.loaded("event", wrongEvent);

        s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveText(
          "Attempt 3 arrived 94 s late",
        );
        s.expect(
          Locator.text(
            "Fails twice, succeeds on attempt 3, each retry inside its wait",
          ),
        ).toExist();
        // Moments as moments; how long ago, for a pointer that rests on one.
        s.expect(Locator.text("27 Nov, 11:00:00 UTC")).toExist();
        s.expect(Locator.text("acme-retry")).toExist();
        s.expect(Locator.text("27 Nov, 11:10:00 UTC")).toExist();
        s.expect(Locator.text("27 Nov, 11:10:05 UTC")).toExist();
        s.expect(Locator.text("(49m ago)")).toBeAbsent();
        // Its scenario and when it was sent are the facts', not the header's.
        s.expect(Locator.text("retry · sent")).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: environmentId }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(HtmlLocator.role("link", { name: "retry" })).toHaveAttribute(
          "href",
          "/canary?scenario=retry&verdict=all",
        );
        s.expect(HtmlLocator.role("link", { name: "Canary" })).toHaveAttribute(
          "href",
          "/canary",
        );

        // The steps: windows and moments written here, the canary's words as they are.
        s.expect(Locator.attr("data-slot", "window")).toHaveCount(2);
        s.expect(Locator.text("by 11:00:05 UTC")).toExist();
        s.expect(Locator.text("11:02:33 to 11:03:18 UTC")).toExist();
        s.expect(Locator.text("11:04:52")).toExist();
        s.expect(Locator.text("succeeded, 200")).toExist();

        const wrong = HtmlLocator.role("row", { name: /^Attempt 3/ });
        s.expect(wrong).toHaveAttribute("data-marked", "");
        s.expect(Locator.attr("data-marked", "")).toHaveCount(1);
        s.expect(Locator.text("94 s late")).toExist();
        s.expect(Locator.attr("data-verdict", "right")).toHaveCount(3);

        // The crumb names the event whole, once: its name says when and what.
        s.expect(Locator.text(eventId(1))).toHaveCount(1);

        // A phone's lines: the moment before what was seen, and nothing
        // said by the API left out rather than shown as a dash.
        s.expect(Locator.text("Saw at 11:04:52: answered 200")).toExist();
        s.expect(Locator.text("Saw: sha256 matches")).toExist();
        s.expect(Locator.text("Says: succeeded, 200")).toExist();
        s.expect(Locator.text("Says: —")).toBeAbsent();
      }),
  );

  it.effect("says a right event is right, and an open one is open", () =>
    Effect.gen(function* () {
      const right = yield* open(eventId(2));
      right.loaded("report", reading(report()));
      right.loaded("event", rightEvent);
      right
        .expect(HtmlLocator.role("heading", { level: 1 }))
        .toHaveText("The service did what it must");
      right.expect(Locator.attr("data-marked", "")).toBeAbsent();

      const pending = yield* open(eventId(3));
      pending.loaded("report", reading(report()));
      pending.loaded("event", openEvent);
      // Its deadline was 11:10; it is noon, and its checks are not done.
      pending
        .expect(HtmlLocator.role("heading", { level: 1 }))
        .toHaveText("Past its deadline, still being checked");
      pending.expect(Locator.text("Not yet")).toExist();
      pending.expect(Locator.text("Nothing yet")).toExist();
      pending.expect(Locator.attr("data-verdict", "open")).toHaveCount(2);

      const early = yield* open(eventId(3));
      early.loaded("report", reading(report()));
      early.loaded(
        "event",
        new CanaryEvent({ ...openEvent, deadline: at("2026-11-27T12:05:00Z") }),
      );
      early
        .expect(HtmlLocator.role("heading", { level: 1 }))
        .toHaveText("Still inside its deadline");
    }),
  );

  it.effect("says plainly when the canary no longer has the event", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("report", reading(report()));
      s.loadFailed(
        "event",
        Failure.from({ _tag: "CanaryEventNotFound", eventId: eventId(1) }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /No such event.*Events that came out right are kept for a week/,
      );
      s.expect(
        HtmlLocator.role("link", { name: "Open the canary" }),
      ).toHaveAttribute("href", "/canary");
    }),
  );

  it.effect("explains a canary when the deployment has none", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("report", reading(null));
      s.loadFailed(
        "event",
        Failure.from({ _tag: "CanaryNotConfigured", message: "none" }),
      );
      s.expect(Locator.attr("data-slot", "no-canary")).toExist();
      s.expect(HtmlLocator.role("alert")).toBeAbsent();
    }),
  );
});

describe("Canary", () => {
  it.effect("is quiet after five minutes, or never heard", () =>
    Effect.sync(() => {
      expect(Canary.isQuiet(now, at("2026-11-27T11:55:00Z"))).toBe(false);
      expect(Canary.isQuiet(now, at("2026-11-27T11:54:59Z"))).toBe(true);
      expect(Canary.isQuiet(now, null)).toBe(true);
    }),
  );

  it.effect("may have stopped only when it has not checked lately", () =>
    Effect.sync(() => {
      const long = at("2026-11-27T11:00:00Z");
      expect(Canary.mayHaveStopped(now, report({ lastCheckedAt: long }))).toBe(
        true,
      );
      expect(Canary.mayHaveStopped(now, report({ lastCheckedAt: null }))).toBe(
        true,
      );
      // It sends only when run: a long time since, or never, is no sign.
      expect(
        Canary.mayHaveStopped(
          now,
          report({ lastSentAt: long, lastCheckedAt: now }),
        ),
      ).toBe(false);
      expect(
        Canary.mayHaveStopped(
          now,
          report({ lastSentAt: null, lastCheckedAt: now }),
        ),
      ).toBe(false);
    }),
  );

  it.effect("says when it was last run, or that nobody has run it", () =>
    Effect.sync(() => {
      expect(Canary.lastRun(now, at("2026-11-27T11:59:20Z"))).toBe(
        "Last run 40s ago",
      );
      expect(Canary.lastRun(now, null)).toBe("Nobody has run it yet");
      expect(Canary.sentLine(1)).toBe("Sent 1 event");
      expect(Canary.sentLine(8)).toBe("Sent 8 events");
    }),
  );

  it.effect("says the verdict in a line", () =>
    Effect.sync(() => {
      expect(Canary.verdictLine(allRight())).toBe("All 2 scenarios right");
      expect(Canary.verdictLine(report())).toBe("1 of 2 scenarios wrong");
      expect(Canary.verdictLine({ scenarios: [scenario()] })).toBe(
        "The one scenario is right",
      );
      expect(Canary.verdictLine({ scenarios: [retry] })).toBe(
        "1 of 1 scenario wrong",
      );
      expect(Canary.verdictLine({ scenarios: [] })).toBe("No scenarios yet");
      // No wrong is not right: a scenario with nothing checked is said apart.
      const silent = { ...scenario(), sent: 0, right: 0, open: 0, wrong: 0 };
      const waiting = { ...scenario(), sent: 3, right: 0, open: 3, wrong: 0 };
      // Nobody ran it: not wrong, and not right either.
      expect(Canary.verdictLine({ scenarios: [scenario(), silent] })).toBe(
        "1 of 2 scenarios right, 1 not run",
      );
      expect(Canary.verdictLine({ scenarios: [scenario(), waiting] })).toBe(
        "1 of 2 scenarios right, 1 not yet checked",
      );
      expect(
        Canary.verdictLine({ scenarios: [scenario(), silent, waiting] }),
      ).toBe("1 of 3 scenarios right, 1 not yet checked, 1 not run");
      expect(Canary.verdictLine({ scenarios: [silent, waiting] })).toBe(
        "Nothing checked yet",
      );
      expect(Canary.verdictLine({ scenarios: [silent, silent] })).toBe(
        "Nothing run in the last 24 hours",
      );
      expect(Canary.verdictLine({ scenarios: [retry, silent] })).toBe(
        "1 of 2 scenarios wrong",
      );
    }),
  );

  it.effect("marks and reads out each hour", () =>
    Effect.sync(() => {
      const [first] = hours(() => ({}));
      const hour = retry.hours[wrongHour];
      if (first === undefined || hour === undefined) throw new Error("hours");
      expect(Canary.hourTone(first)).toBe("quiet");
      expect(Canary.hourTone(hour)).toBe("marked");
      expect(Canary.hourLabel(hour)).toBe(
        "10:00 to 11:00 UTC: 60 sent, 57 right, 0 open, 3 wrong",
      );
      const quiet = retry.hours[0];
      if (quiet === undefined) throw new Error("hours");
      expect(Canary.hourTone(quiet)).toBe("empty");
      expect(Canary.hourLabel(quiet)).toBe("12:00 to 13:00 UTC: nothing sent");
    }),
  );

  it.effect("writes a step's window", () =>
    Effect.sync(() => {
      const t = (iso: string) => at(`2026-11-27T${iso}Z`);
      expect(
        Canary.stepWindow({
          expectedFrom: t("12:00:30"),
          expectedBy: t("12:01:15"),
        }),
      ).toBe("12:00:30 to 12:01:15 UTC");
      expect(
        Canary.stepWindow({ expectedFrom: null, expectedBy: t("12:00:05") }),
      ).toBe("by 12:00:05 UTC");
      expect(
        Canary.stepWindow({ expectedFrom: t("12:02:33"), expectedBy: null }),
      ).toBe("from 12:02:33 UTC");
      expect(
        Canary.stepWindow({ expectedFrom: null, expectedBy: null }),
      ).toBeNull();
    }),
  );

  it.effect("asks for the wrong ones unless told otherwise", () =>
    Effect.sync(() => {
      expect(Canary.verdictQuery(undefined)).toBe("wrong");
      expect(Canary.verdictQuery("open")).toBe("open");
      expect(Canary.verdictQuery("all")).toBeUndefined();
      expect(Canary.emptyEvents({}).title).toBe("Nothing is wrong.");
      expect(Canary.emptyEvents({ before: eventId(1) }).title).toBe(
        "Nothing older",
      );
      expect(Canary.emptyEvents({ verdict: "right" }).title).toBe(
        "Nothing came out right.",
      );
      expect(
        Canary.emptyEvents({ verdict: "all", scenario: "retry" }).text,
      ).toBe("It sends only when run: send one above.");
      expect(Canary.emptyEvents({ verdict: "all" }).text).toBe(
        "It sends only when run: run it above.",
      );
      // A list narrowed by a verdict says only its state: the filters say the rest.
      expect(Canary.emptyEvents({ verdict: "open" }).text).toBeUndefined();
    }),
  );

  it.effect("links the environment only when it is one", () =>
    Effect.sync(() => {
      expect(
        Canary.environmentOf(
          new CanaryTarget({ api: "https://a.test", environmentId }),
        ),
      ).toBe(environmentId);
      expect(
        Canary.environmentOf(
          new CanaryTarget({ api: "https://a.test", environmentId: "acme" }),
        ),
      ).toBeNull();
    }),
  );

  it.effect("heads an event by where it stands", () =>
    Effect.sync(() => {
      const deadline = at("2026-11-27T12:00:00Z");
      expect(headline({ verdict: "wrong", finding: null, deadline }, now)).toBe(
        "The service did not do what it must",
      );
      expect(headline(wrongEvent, now)).toBe("Attempt 3 arrived 94 s late");
      expect(
        headline(
          { verdict: "open", finding: null, deadline },
          at("2026-11-27T11:59:59Z"),
        ),
      ).toBe("Still inside its deadline");
      // At its deadline, or past it, the last checks are still to be made.
      expect(headline({ verdict: "open", finding: null, deadline }, now)).toBe(
        "Past its deadline, still being checked",
      );
    }),
  );
});

describe("Failure, of the canary", () => {
  it.effect("says each reason it could not be read differently", () =>
    Effect.sync(() => {
      const messages = (["unreachable", "refused", "unreadable"] as const).map(
        (reason) => unreadable(reason),
      );
      expect(messages.map((failure) => failure.reason)).toEqual([
        "unreachable",
        "unreadable",
        "unreadable",
      ]);
      expect(new Set(messages.map((failure) => failure.message)).size).toBe(3);
      expect(
        Failure.from({ _tag: "CanaryEventNotFound", eventId: "evt_1" }).reason,
      ).toBe("not-found");
      expect(
        Failure.from({ _tag: "CanaryNotConfigured", message: "x" }),
      ).toMatchObject({
        reason: "not-found",
        message: "This deployment has no canary.",
      });
    }),
  );

  it.effect(
    "says why a run failed: never that nothing was sent when that is not known",
    () =>
      Effect.sync(() => {
        const run = (reason: string) =>
          Failure.fromRun({
            _tag: "CanaryUnreadable",
            reason,
            message: "upstream",
          });
        expect(run("unreachable").reason).toBe("unreachable");
        expect(run("unreachable").message).toContain(
          "whether it sent anything is not known",
        );
        expect(run("unreadable").message).toContain(
          "whether it sent anything is not known",
        );
        expect(run("refused").message).toContain("DURABLEHOOKS_CANARY_TOKEN");
        expect(run("unsupported").reason).toBe("unreadable");
        expect(run("unsupported").message).toContain(
          "older than this control plane",
        );
        // The canary's own refusals, in its own words.
        expect(
          Failure.fromRun({
            _tag: "CanaryCannotSend",
            message: "Acme could not confirm its routing. Nothing was sent.",
          }),
        ).toMatchObject({
          reason: "unreachable",
          message: "Acme could not confirm its routing. Nothing was sent.",
        });
        expect(
          Failure.fromRun({
            _tag: "CanaryUnknownScenario",
            scenarios: ["x"],
            message: 'Acme has no scenario named "x".',
          }),
        ).toMatchObject({
          reason: "not-found",
          message: 'Acme has no scenario named "x".',
        });
        expect(
          Failure.fromRun({ _tag: "CanaryNotConfigured", message: "x" })
            .message,
        ).toBe("This deployment has no canary.");
        expect(
          Failure.fromRun({
            _tag: "ServiceUnavailable",
            message: "The service could not be reached. Try again.",
          }).message,
        ).toBe("The service could not be reached. Try again.");
      }),
  );
});

describe("an event beside the Canary screen", () => {
  const events = {
    events: [summary(1), summary(2, { scenario: "steady" })],
    next: null,
  };
  const link = (n: number) =>
    Locator.inside(
      HtmlLocator.role("row", {
        name: n === 1 ? /retry/ : /steady/,
      }),
      Locator.attr("data-slot", "row-link"),
    );
  const panel = HtmlLocator.role("complementary", { name: "The event" });

  it.effect(
    "a row's click opens its event beside the list; J moves, Esc closes",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("report", reading(report()));
        s.loaded("events", events);
        s.expect(panel).toBeAbsent();
        s.expect(link(1)).toHaveAttribute(
          "href",
          `/canary?event=${eventId(1)}`,
        );
        s.click(link(1)).expectExact(Router.PatchSearch);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { event: eventId(1) },
          history: "push",
        });
        s.resolve(Router.PatchSearch, "navigated");

        const opened = yield* list({ event: eventId(1) });
        opened.loaded("report", reading(report()));
        opened.loaded("events", events);
        opened.expect(panel).toExist();
        opened.expect(link(1)).toHaveAttribute("aria-current", "true");
        // Another row's click moves the panel in the same step of history,
        // so Back closes it.
        opened.click(link(2)).expectExact(Router.PatchSearch);
        expect(opened.pending[0]?.command.args).toMatchObject({
          patch: { event: eventId(2) },
          history: "replace",
        });
        opened.resolve(Router.PatchSearch, "navigated");
        // The events' own read is the list's, whatever is open.
        expect(
          opened.current.queryInfo().find((query) => query.name === "events")
            ?.args,
        ).toEqual({ scenario: undefined, verdict: "wrong", before: undefined });

        opened.fireDocument("keydown", { key: "j" });
        expect(opened.pending[0]?.command.args).toMatchObject({
          ref: { key: `CanaryEventRow[${eventId(2)}]` },
        });
        expect(opened.pending[1]?.command.args).toMatchObject({
          patch: { event: eventId(2) },
          history: "replace",
        });
        opened.resolve(HtmlCommand.Focus, { found: true });
        opened.resolve(Router.PatchSearch, "navigated");

        opened.childEmit(
          CanaryEventPage,
          eventId(1),
          CanaryEventPageEvents.Closed(),
        );
        expect(opened.pending[0]?.command.args).toMatchObject({
          patch: { event: undefined },
          history: "push",
        });
        opened.resolve(Router.PatchSearch, "navigated");
        opened.resolve(HtmlCommand.Focus, { found: true });
        opened.fireDocument("keydown", { key: "Escape" });
        opened.resolve(Router.PatchSearch, "navigated");
        opened.resolve(HtmlCommand.Focus, { found: true });

        // An event open on another page: closed here, focus goes back to
        // the list, never to nothing.
        const away = yield* list({ event: eventId(9) });
        away.loaded("report", reading(report()));
        away.loaded("events", events);
        away.fire(link(1), "focusin", { within: false });
        away.fireDocument("keydown", { key: "Escape" });
        expect(away.pending[1]?.command.args).toMatchObject({
          ref: { key: "CanaryEventsList" },
        });
        away.resolve(Router.PatchSearch, "navigated");
        away.resolve(HtmlCommand.Focus, { found: true });
      }),
  );

  it.effect(
    "the event in the panel: a bar to its own page and a close, a heading under the screen's, its steps' accounts under their names",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CanaryEventPageNoDeps, {
          route: AdminRoute.CanaryEvent({ params: { eventId: eventId(1) } }),
          now,
          layout: "panel",
        });
        s.loaded("report", reading(report()));
        s.loaded("event", wrongEvent);

        s.expect(HtmlLocator.role("heading", { level: 1 })).toBeAbsent();
        s.expect(
          HtmlLocator.role("heading", {
            level: 2,
            name: "Attempt 3 arrived 94 s late",
          }),
        ).toExist();
        s.expect(HtmlLocator.role("link", { name: "Canary" })).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "Open on its own page" }),
        ).toHaveAttribute("href", `/canary/events/${eventId(1)}`);
        // The three accounts are under each step's name, not in columns.
        s.expect(Locator.text("Saw at 11:04:52: answered 200")).toExist();
        expect(
          String(
            s.get(HtmlLocator.role("columnheader", { name: "Expected" })).attrs
              ?.class,
          ),
        ).toMatch(/(^| )hidden( |$)/);

        s.click(HtmlLocator.role("button", { name: "Close" })).emitted(
          CanaryEventPageEvents.Closed(),
        );
      }),
  );
});
