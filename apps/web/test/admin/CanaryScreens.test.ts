/**
 * The Canary screens: the status page in each state a report can be in,
 * how its list of events is narrowed and paged, one event and its steps,
 * and the sentences they are written with. Each is given what its queries
 * would have had.
 */
import { describe, expect } from "bun:test";
import { CanaryEvent, CanaryTarget } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import * as Canary from "../../src/admin/domain/Canary.ts";
import {
  CanaryEventPageNoDeps,
  headline,
} from "../../src/admin/pages/canary/CanaryEventPage.ts";
import {
  CanaryPageMessage,
  CanaryPageNoDeps,
  ReadCanaryAgain,
} from "../../src/admin/pages/canary/CanaryPage.ts";
import { CanaryTag } from "../../src/admin/queries/tags.ts";
import { AdminRoute, type CanaryListVerdict } from "../../src/admin/routes.ts";
import * as Failure from "../../src/admin/services/Failure.ts";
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
import { environmentId, now } from "./fixtures.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const list = (
  search: {
    scenario?: string;
    verdict?: CanaryListVerdict;
    before?: ReturnType<typeof eventId>;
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
      s.expect(Locator.attr("data-slot", "canary-target")).toHaveText(
        /A customer of https:\/\/api\.durablehooks\.test, sending to env_/,
      );
      s.expect(
        HtmlLocator.role("link", { name: environmentId }),
      ).toHaveAttribute("href", `/environments/${environmentId}`);
      s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
        /Last sent 40s ago · last checked 1m ago/,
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

        // The totals, and what a repeat is.
        s.expect(Locator.attr("data-slot", "stat-value")).toHaveCount(6);
        s.expect(Locator.text("13,440")).toExist();
        s.expect(Locator.text("still being checked")).toExist();
        s.expect(Locator.text("not wrong: at least once")).toExist();
        s.expect(Locator.text("212 ms")).toExist();
        s.expect(Locator.text("median; p99 812 ms")).toExist();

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

        // The wrong events, each to its own screen.
        s.expect(HtmlLocator.role("link", { name: "1h ago" })).toHaveAttribute(
          "href",
          `/canary/events/${eventId(1)}`,
        );
        s.expect(Locator.text("Attempt 3 arrived 94 s late")).toExist();
        s.expect(Locator.text("Attempt 2 arrived before its wait")).toExist();
        s.expect(Locator.attr("data-verdict", "wrong")).toHaveCount(2);
      }),
  );

  it.effect("warns that a quiet canary's counts say nothing", () =>
    Effect.gen(function* () {
      const s = yield* list();
      s.loaded(
        "report",
        reading(report({ lastSentAt: at("2026-11-27T11:50:00Z") })),
      );
      s.loaded("events", { events: [], next: null });

      const warning = Locator.attr("data-slot", "canary-quiet");
      s.expect(warning).toHaveText(/The canary may have stopped\./);
      s.expect(warning).toHaveText(
        /It last sent an event 10m ago and last checked 1m ago\. Until it sends again, these counts say nothing about the service\./,
      );
    }),
  );

  it.effect("warns when the canary has never sent", () =>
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
        /It has never sent an event, and has never checked one\./,
      );
      s.expect(Locator.attr("data-slot", "canary-heard")).toHaveText(
        /Last sent never · last checked never/,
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
        s.expect(none).toHaveText(/This deployment has no canary\./);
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
          .toHaveText(/This could not be loaded.*The canary did not answer\./);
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
            /This could not be read.*a report this control plane cannot read.*one may be ahead of the other/,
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

      const verdict = HtmlLocator.role("group", { name: "Verdict" });
      s.expect(verdict).toExist();
      s.expect(HtmlLocator.role("link", { name: "Wrong" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      const filters = HtmlLocator.role("group", { name: "Filters" });
      for (const [name, address] of [
        ["Wrong", "/canary?scenario=retry"],
        ["Open", "/canary?scenario=retry&verdict=open"],
        ["Right", "/canary?scenario=retry&verdict=right"],
        ["All", "/canary?scenario=retry&verdict=all"],
        ["Every scenario", "/canary"],
        ["steady", "/canary?scenario=steady"],
      ] as const) {
        s.expect(
          Locator.inside(filters, HtmlLocator.role("link", { name })),
        ).toHaveAttribute("href", address);
      }
      s.expect(
        Locator.inside(filters, HtmlLocator.role("link", { name: "retry" })),
      ).toHaveAttribute("aria-current", "true");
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
      open
        .expect(
          Locator.text(
            "No event of the scenario steady is still being checked.",
          ),
        )
        .toExist();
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
        /sending to acme-canary/,
      );
      s.expect(HtmlLocator.role("link", { name: "acme-canary" })).toBeAbsent();
    }),
  );
});

describe("CanaryEventPage", () => {
  const open = (id = eventId(1)) =>
    HtmlScene.make(CanaryEventPageNoDeps, {
      route: AdminRoute.CanaryEvent({ params: { eventId: id } }),
      now,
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
        s.expect(Locator.text("27 Nov, 11:00:00 UTC (1h ago)")).toExist();
        s.expect(Locator.text("acme-retry")).toExist();
        s.expect(Locator.text("27 Nov, 11:10:00 UTC")).toExist();
        s.expect(Locator.text("27 Nov, 11:10:05 UTC (49m ago)")).toExist();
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

        // The crumb names the event whole: its name says when and what.
        s.expect(Locator.text(eventId(1))).toHaveCount(2);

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
        /No such event.*keeps events that came out right for a week/,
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
      expect(
        Canary.mayHaveStopped(now, {
          lastSentAt: now,
          lastCheckedAt: at("2026-11-27T11:00:00Z"),
        }),
      ).toBe(true);
      expect(
        Canary.mayHaveStopped(now, { lastSentAt: now, lastCheckedAt: now }),
      ).toBe(false);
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
      expect(Canary.verdictLine({ scenarios: [scenario(), silent] })).toBe(
        "1 of 2 scenarios right, 1 not yet checked",
      );
      expect(
        Canary.verdictLine({ scenarios: [scenario(), silent, waiting] }),
      ).toBe("1 of 3 scenarios right, 2 not yet checked");
      expect(Canary.verdictLine({ scenarios: [silent, waiting] })).toBe(
        "Nothing checked yet",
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
      ).toBe("The canary keeps no event of the scenario retry.");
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
});
