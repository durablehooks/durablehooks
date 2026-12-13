/**
 * The screens of verification (docs/signatures.md, "The dashboard"): the
 * Requests list's marks and filter, a request's Verification card and
 * Check again, a source's screen and its sections (its secret, test
 * events, checking held requests again), Connections (where webhooks go,
 * sources and destinations, and their two kinds of secret) and
 * a destination's signing secret, and the Overview's figure and banners.
 */
import { SourceDelivery } from "../../src/app/pages/sources/SourceDelivery.ts";
import { SourcesOverview, verifyOf } from "@durablehooks/api/Sources";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { describe, expect, test } from "bun:test";
import { RequestListEntry } from "@durablehooks/api/Verdicts";
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { it } from "@durablehooks/testing/it";
import {
  PreviousSecret,
  SecretSummary,
} from "@durablehooks/signatures/domain/SecretSummary";
import { Component, Query, Router } from "@effect/ui";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story, TestHost } from "@effect/ui/testing";
import { DateTime, Effect, Redacted } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { FetchHttpClient } from "effect/http";
import * as Format from "#lib/format";
import { Filter, FilterEvents } from "#ui/filter";
import {
  DestinationSecretMessage,
  DestinationSecretNoDeps,
  RevealDestinationSecret,
  RollDestinationSecret,
} from "../../src/app/pages/connections/DestinationSecret.ts";
import {
  carries,
  carriesNow,
  ConnectionsPageNoDeps,
} from "../../src/app/pages/connections/ConnectionsPage.ts";
import {
  VerifyInCode,
  VerifyInCodeMessage,
} from "../../src/app/pages/connections/VerifyInCode.ts";
import { OverviewPageNoDeps } from "../../src/app/pages/overview/OverviewPage.ts";
import {
  CheckRequest,
  RequestPageMessage,
  RequestPageNoDeps,
  ReplayDelivery,
  CancelDelivery,
  ReplayRequest,
} from "../../src/app/pages/requests/RequestPage.ts";
import {
  RequestsPageMessage,
  RequestsPageNoDeps,
} from "../../src/app/pages/requests/RequestsPage.ts";
import {
  CheckHeldBatch,
  CheckHeldSection,
  CheckHeldSectionMessage,
  CheckHeldSectionNoDeps,
  ReviewHeld,
  scopeOf,
} from "../../src/app/pages/sources/CheckHeldSection.ts";
import {
  doneText,
  RefreshVerification,
  RemoveSourceSecret,
  SecretSection,
  SecretSectionMessage,
  SecretSectionNoDeps,
  SetSourceSecret,
} from "../../src/app/pages/sources/SecretSection.ts";
import {
  signable,
  SourcePageNoDeps,
} from "../../src/app/pages/sources/SourcePage.ts";
import {
  buildPayload,
  consequence as consequenceOf,
  failsCheck,
  SendTestEvent,
  TestEventSection,
  TestEventSectionMessage,
  TestEventSectionNoDeps,
} from "../../src/app/pages/sources/TestEventSection.ts";
import { GetAttempt } from "../../src/app/queries/GetAttempt.ts";
import { GetRequest } from "../../src/app/queries/GetRequest.ts";
import { GetTimeline } from "../../src/app/queries/GetTimeline.ts";
import { ListMembers } from "../../src/app/queries/ListMembers.ts";
import { GetRouting } from "../../src/app/queries/GetRouting.ts";
import { ListSecrets } from "../../src/app/queries/ListSecrets.ts";
import * as Verdict from "../../src/app/domain/Verdict.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  noAlerts,
  activity,
  environmentId,
  now,
  request,
  requestId,
  routing,
  source,
  sourceSecret,
  sources,
  noIssues,
  receivedBefore,
  neverReceived,
} from "./fixtures.ts";
import {
  checkedAgain,
  checkedRequest,
  failures,
  passed,
  previous,
  testEvent,
  verdict,
} from "./verdicts.ts";
import { checkedTimeline } from "./timelines.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3x9";

describe("the Requests list", () => {
  const open = (
    search: Parameters<typeof AppRoute.Requests>[0]["search"] = {},
  ) =>
    HtmlScene.make(RequestsPageNoDeps, {
      route: AppRoute.Requests({ params, search }),
      now,
      ingest: "https://in.acme.test/in/k3v8q2x9",
      capture: "https://in.acme.test/in/k3v8q2x9",
      environment: "production",
      local: false,
      freshness: "live",
      workspaceId: null,
    }).pipe(
      Effect.map((s) => {
        s.loaded("seen", sources());
        return s;
      }),
    );
  const entry = (
    index: number,
    verification: RequestListEntry["verification"],
    test = false,
  ) =>
    new RequestListEntry({
      ...request(index, {
        deliveries:
          verification?.held === true
            ? { pending: 0, delivered: 0, failed: 0 }
            : { pending: 0, delivered: 1, failed: 0 },
      }),
      verification,
      test,
    });

  it.effect(
    "marks a failed row delivered anyway and a test event, and says a held one is held once, in its deliveries",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing()).loaded("page", {
          items: [
            entry(1, verdict(passed())),
            entry(2, verdict(failures.NoMatch)),
            entry(3, verdict(failures.NoMatch, "report")),
            entry(4, null),
            entry(5, verdict(passed()), true),
          ],
          next: null,
        });
        // Verified is the usual, and goes unmarked: only a failure is.
        s.expect(Locator.attr("data-verdict", "verified")).toBeAbsent();
        // Held is said once, where its deliveries would be, not beside its
        // name too: once in each of the row's two layouts (stacked when
        // the list is narrow, in columns when wide), of which CSS shows one.
        s.expect(Locator.attr("data-verdict", "held")).toBeAbsent();
        const meta = Locator.attr("data-slot", "row-meta");
        s.expect(
          Locator.inside(meta, Locator.attr("data-slot", "held")),
        ).toHaveText(/Held/);
        s.expect(Locator.inside(meta, Locator.text("Held"))).toHaveCount(1);
        s.expect(Locator.text("Held")).toHaveCount(2);
        s.expect(Locator.attr("data-verdict", "delivered")).toHaveText(
          /Failed, delivered/,
        );
        s.expect(Locator.attr("data-slot", "test-event")).toHaveCount(1);
        s.expect(Locator.text("Not delivered")).toBeAbsent();
        // Never "Not routed" for a held one: it was routed, and held.
        s.expect(Locator.text("Not routed")).toBeAbsent();
      }),
  );

  it.effect("narrows by verdict, in the address, from its newest page", () =>
    Effect.gen(function* () {
      const s = yield* open({ before: requestId(9) });
      s.loaded("routing", routing()).loaded("page", { items: [], next: null });
      s.childEmit(
        Filter,
        "verification",
        FilterEvents.Picked({ value: "failed" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { verification: "failed", before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");

      const story = yield* Story.make(RequestsPageNoDeps, {
        route: AppRoute.Requests({
          params,
          search: { verification: "failed" },
        }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        capture: "https://in.acme.test/in/k3v8q2x9",
        environment: "production",
        local: false,
        freshness: "live",
        workspaceId: null,
      });
      story
        .loaded("seen", sources())
        .loaded("routing", routing())
        .loaded("page", { items: [], next: null });
      story
        .send(RequestsPageMessage.SelectedVerification({ verification: "" }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { verification: undefined },
      });
      story.resolve(Router.PatchSearch, "navigated");
    }),
  );
});

describe("a request's Verification card", () => {
  // The Verify stage chosen on the timeline: what the card was.
  const props = {
    route: AppRoute.Request({
      params: { ...params, requestId: requestId(1) },
      search: { step: "verify" },
    }),
    now,
    ingest,
    environment: "production",
    local: true,
    freshness: "polling" as const,
    layout: "page" as const,
    workspaceId: null,
  };
  const open = () => HtmlScene.make(RequestPageNoDeps, props);
  const card = Locator.attr("data-slot", "verification");

  it.effect("a request not checked has no card", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(null)).loaded(
        "timeline",
        checkedTimeline(null),
      );
      s.expect(card).toBeAbsent();
      s.expect(
        HtmlLocator.role("button", {
          name: "Replay request to all its destinations",
        }),
      ).toExist();
    }),
  );

  it.effect("verified: its rows, and every step passed", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(verdict(passed()))).loaded(
        "timeline",
        checkedTimeline(verdict(passed())),
      );
      s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
        /^Checked asStripePreset · .*ModeEnforceSecretending 9f2c$/,
      );
      s.expect(Locator.attr("data-slot", "reason")).toBeAbsent();
      s.expect(
        Locator.inside(card, Locator.attr("data-passed", "true")),
      ).toHaveCount(4);
      s.expect(
        Locator.inside(card, Locator.attr("data-passed", "false")),
      ).toBeAbsent();
      s.expect(Locator.text("Signature matched")).toExist();
      s.expect(Locator.text("02:00:00 UTC")).toBeAbsent();
      s.expect(Locator.text("11:59:19 UTC")).toExist();
      s.expect(
        HtmlLocator.role("button", { name: "Check this request again" }),
      ).toBeAbsent();
    }),
  );

  it.effect(
    "verified by the previous secret, while it is rolled, says so",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(passed(previous)))).loaded(
          "timeline",
          checkedTimeline(verdict(passed(previous))),
        );
        s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
          /Secretending 1a2b · previous$/,
        );
      }),
  );

  for (const tag of [
    "NoSecret",
    "MissingHeader",
    "MalformedHeader",
    "TimestampOutside",
    "NoMatch",
  ] as const) {
    it.effect(`held for ${tag}: why, Check again once, and no Replay`, () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(failures[tag]))).loaded(
          "timeline",
          checkedTimeline(verdict(failures[tag])),
        );
        const reason = Verdict.reasonOf(failures[tag]);
        s.expect(Locator.attr("data-reason", tag)).toHaveText(
          reason === undefined ? "" : Verdict.reasonText(reason, "stripe"),
        );
        s.expect(Locator.attr("data-verdict", "held")).toHaveText(/Held/);
        s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
          /ModeEnforce/,
        );
        s.expect(
          Locator.inside(card, Locator.attr("data-passed", "false")),
        ).toHaveCount(1);
        // Held is the Verify row's word, and Deliver says it was skipped
        // where the lanes would be, with no button of its own.
        const axis = Locator.attr("data-slot", "timeline-axis");
        s.expect(
          Locator.inside(
            axis,
            HtmlLocator.role("button", { name: "Verify: Held" }),
          ),
        ).toExist();
        s.expect(
          Locator.inside(axis, Locator.attr("data-slot", "nothing-delivered")),
        ).toHaveText(/^Deliver Skipped$/);
        s.expect(
          HtmlLocator.role("button", {
            name: "Replay request to all its destinations",
          }),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Check this request again" }),
        ).toHaveCount(1);
        s.expect(
          Locator.text(
            "dh requests verify req_01M8E3EC4TV8ZV9Y0EM9DK4201 --local",
          ),
        ).toExist();
        // Set secret only where a secret is what puts it right.
        const fixable = tag === "NoSecret" || tag === "NoMatch";
        const setSecret = s.expect(
          HtmlLocator.role("link", { name: "Set secret" }),
        );
        if (fixable) {
          setSecret.toHaveAttribute(
            "href",
            `/env/${environmentId}/sources/stripe`,
          );
        } else {
          setSecret.toBeAbsent();
        }
      }),
    );
  }

  // What to do is the reason's tooltip (`Verdict.reasonTip`, tested with
  // the words); the docs say more.
  it.effect("the reason links to the docs on why one fails", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
        "timeline",
        checkedTimeline(verdict(failures.NoMatch)),
      );
      s.expect(
        Locator.inside(card, HtmlLocator.role("link", { name: "Docs" })),
      ).toHaveAttribute(
        "href",
        "/docs/verifying-signatures#reading-why-one-failed",
      );
    }),
  );

  it.effect("in report mode: failed, and delivered anyway, with Replay", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "request",
        checkedRequest(verdict(failures.NoMatch, "report")),
      ).loaded(
        "timeline",
        checkedTimeline(verdict(failures.NoMatch, "report")),
      );
      // Said by its mark and its mode, and by no banner above.
      s.expect(Locator.attr("data-slot", "deliveries-note")).toBeAbsent();
      s.expect(
        Locator.inside(card, Locator.attr("data-verdict", "delivered")),
      ).toHaveText(/Failed, delivered/);
      s.expect(
        HtmlLocator.role("button", {
          name: "Replay request to all its destinations",
        }),
      ).toExist();
      s.expect(
        HtmlLocator.role("button", { name: "Check this request again" }),
      ).toBeAbsent();
    }),
  );

  it.effect("a test event says it is one", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(verdict(passed()), true)).loaded(
        "timeline",
        checkedTimeline(verdict(passed()), true),
      );
      // Its mark in the head says it, and nothing else does again.
      s.expect(Locator.attr("data-slot", "test-event")).toExist();
      s.expect(
        Locator.text("A test event: signed by Durablehooks"),
      ).toBeAbsent();
    }),
  );

  it.effect("checks again, and says each of the endpoint's outcomes", () =>
    Effect.gen(function* () {
      const outcomes = [
        [
          checkedAgain("verified", verdict(passed()), 1),
          "Verified, queued for delivery",
        ],
        [checkedAgain("released", null, 1), "Released, queued for delivery"],
        [checkedAgain("held", verdict(failures.NoMatch)), "Still held"],
        [
          checkedAgain("notHeld", verdict(passed())),
          "Not held, so nothing was done",
        ],
      ] as const;
      for (const [check, title] of outcomes) {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
          "timeline",
          checkedTimeline(verdict(failures.NoMatch)),
        );
        s.click(
          Locator.inside(
            card,
            HtmlLocator.role("button", { name: "Check this request again" }),
          ),
        ).expectExact(CheckRequest);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: false,
        });
        s.resolve(
          CheckRequest,
          RequestPageMessage.SucceededCheckRequest({ check }),
        );
        s.expect(Locator.attr("data-slot", "checked-again")).toHaveText(
          new RegExp(title),
        );
      }
    }),
  );

  it.effect(
    "what checking again says comes in without drawing the commands below it anew",
    () =>
      // A scene draws the view, never patches it, so this mounts the page
      // on the runtime's test host and reads its log: a copy button drawn
      // anew is unmounted and mounted again, and loses what it was saying.
      Effect.gen(function* () {
        const held = checkedRequest(verdict(failures.MissingHeader));
        const root = yield* TestHost.mount(
          RequestPageNoDeps.pipe(
            Component.provide([
              GetRequest.toLayer(() => Effect.succeed(held)),
              GetTimeline.toLayer(() =>
                Effect.succeed(
                  checkedTimeline(verdict(failures.MissingHeader)),
                ),
              ),
              GetAttempt.toLayer(() => Effect.never),
              ListMembers.toLayer(() => Effect.never),
              // Nothing is chosen on the timeline here.
              Router.PatchSearch.toLayer(() => Effect.never),
              // Nothing is sent from Edit and send here.
              Router.Push.toLayer(() => Effect.never),
              CheckRequest.toLayer(() =>
                Effect.succeed(
                  RequestPageMessage.SucceededCheckRequest({
                    check: checkedAgain(
                      "held",
                      verdict(failures.MissingHeader),
                    ),
                  }),
                ),
              ),
              ReplayRequest.toLayer(() => Effect.never),
              ReplayDelivery.toLayer(() => Effect.never),
              CancelDelivery.toLayer(() => Effect.never),
              GetRouting.toLayer(() => Effect.never),
            ]),
          ),
          props,
        );
        yield* TestHost.settle;
        expect(root.text()).toContain("CLI");
        const copyButtons = () =>
          root
            .log()
            .flatMap((entry) =>
              "path" in entry &&
              /CopyButton\[verify-(request|locally)\]$/.test(entry.path) &&
              (entry._tag === "Mounted" || entry._tag === "Unmounted")
                ? [`${entry._tag} ${entry.path.replace(/.*\//, "")}`]
                : [],
            );
        expect(copyButtons()).toEqual([
          "Mounted CopyButton[verify-request]",
          "Mounted CopyButton[verify-locally]",
        ]);
        root.send(RequestPageMessage.ClickedCheckAgain());
        yield* TestHost.settle;
        expect(root.text()).toContain("Still heldFailed the same way again");
        expect(copyButtons()).toEqual([
          "Mounted CopyButton[verify-request]",
          "Mounted CopyButton[verify-locally]",
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(TestHost.layer()),
        // The card's tester sets a secret through the API: never here,
        // where no request is held for a reason a secret could fix.
        Effect.provide(FetchHttpClient.layer),
      ),
  );

  it.effect(
    "held with no secret: the command that checks it on your machine still carries its signature",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(failures.NoSecret))).loaded(
          "timeline",
          checkedTimeline(verdict(failures.NoSecret)),
        );
        s.expect(
          Locator.text('-H "stripe-signature: t=1795769959,v1='),
        ).toExist();
      }),
  );

  it.effect(
    "released because its source no longer verifies: what came of it stays when the card goes",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
          "timeline",
          checkedTimeline(verdict(failures.NoMatch)),
        );
        s.click(
          Locator.inside(
            card,
            HtmlLocator.role("button", { name: "Check this request again" }),
          ),
        ).expectExact(CheckRequest);
        s.resolve(
          CheckRequest,
          RequestPageMessage.SucceededCheckRequest({
            check: checkedAgain("released", null, 1),
          }),
        );
        // Read again: its source no longer verifies, so it has no verdict.
        s.loaded("request", checkedRequest(null));
        s.expect(card).toBeAbsent();
        s.expect(Locator.attr("data-slot", "checked-again")).toHaveText(
          /Released, queued for delivery/,
        );
      }),
  );

  it.effect(
    "held again for another reason says the new one, though the new verdict is read before the check's answer",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "request",
          checkedRequest(verdict(failures.MissingHeader)),
        ).loaded("timeline", checkedTimeline(verdict(failures.MissingHeader)));
        s.click(
          Locator.inside(
            card,
            HtmlLocator.role("button", { name: "Check this request again" }),
          ),
        ).expectExact(CheckRequest);
        // Live, the check's row is pushed and the request read again with
        // its new verdict before the check itself answers.
        s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
          "timeline",
          checkedTimeline(verdict(failures.NoMatch)),
        );
        s.resolve(
          CheckRequest,
          RequestPageMessage.SucceededCheckRequest({
            check: checkedAgain("held", verdict(failures.NoMatch)),
          }),
        );
        const banner = Locator.attr("data-slot", "checked-again");
        // Said against what was shown when it was asked: a reason given
        // anew, never "the same way again".
        s.expect(banner).toHaveText(
          /^(?![\s\S]*the same way again)[\s\S]*Still held/,
        );
      }),
  );

  it.effect("says plainly why it could not be checked again", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, props);
      story
        .loaded("request", checkedRequest(verdict(failures.NoMatch)))
        .loaded("timeline", checkedTimeline(null));
      story
        .send(RequestPageMessage.ClickedCheckAgain())
        .expectExact(CheckRequest);
      story.resolve(
        CheckRequest,
        RequestPageMessage.FailedCheckRequest({
          message: "A secret could not be read: set it again.",
        }),
      );
      expect(story.model.checkError).toBe(
        "A secret could not be read: set it again.",
      );
      expect(story.model.checked).toBeNull();
    }),
  );

  it.effect(
    "checking again while Live reads nothing itself, and while polling reads the verdict and this request's timeline",
    () =>
      Effect.gen(function* () {
        const own = (n: number) => ({ environmentId, requestId: requestId(n) });
        const checkAgain = (freshness: "live" | "polling") =>
          Effect.gen(function* () {
            const story = yield* Story.make(RequestPageNoDeps, {
              ...props,
              freshness,
            });
            story
              .loaded("request", checkedRequest(verdict(failures.NoMatch)))
              .loaded("timeline", checkedTimeline(verdict(failures.NoMatch)));
            story
              .send(RequestPageMessage.ClickedCheckAgain())
              .expectExact(CheckRequest);
            const command = story.pending[0]!.command;
            story.resolve(
              CheckRequest,
              RequestPageMessage.FailedCheckRequest({ message: "No." }),
            );
            return command;
          });

        // Live: the check's row is pushed, and read through the page's
        // watcher; invalidating too would restart that read.
        const live = yield* checkAgain("live");
        expect(Query.invalidatesEntry(live, GetRequest, own(1))).toBe(false);
        expect(Query.invalidatesEntry(live, GetTimeline, own(1))).toBe(false);

        const polling = yield* checkAgain("polling");
        expect(Query.invalidatesEntry(polling, GetRequest, own(1))).toBe(true);
        expect(Query.invalidatesEntry(polling, GetTimeline, own(1))).toBe(true);
        expect(Query.invalidatesEntry(polling, GetTimeline, own(2))).toBe(
          false,
        );
      }),
  );

  it.effect("a replay the API refuses as held is said plainly", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "request",
        checkedRequest(verdict(failures.NoMatch, "report")),
      ).loaded(
        "timeline",
        checkedTimeline(verdict(failures.NoMatch, "report")),
      );
      s.click(
        HtmlLocator.role("button", {
          name: "Replay request to all its destinations",
        }),
      ).expectNone();
      s.click(
        Locator.inside(
          HtmlLocator.role("alertdialog"),
          HtmlLocator.role("button", { name: "Replay request" }),
        ),
      ).expectExact(ReplayRequest);
      s.resolve(
        ReplayRequest,
        RequestPageMessage.FailedReplayRequest({
          message:
            "This request failed verification and is held: it is not replayed round the check. Check it again once its source's secret is right.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /is not replayed round the check/,
      );
    }),
  );
});

describe("a source's screen", () => {
  const open = (name = "stripe", local = true) =>
    HtmlScene.make(SourcePageNoDeps, {
      route: AppRoute.Source({ params: { ...params, source: name } }),
      now,
      ingest,
      local,
      freshness: "polling",
    }).pipe(
      Effect.tap((scene) =>
        Effect.sync(() => {
          scene.loaded("routing", routing());
        }),
      ),
    );
  const failedPage = {
    items: [
      new RequestListEntry({
        ...request(1, { deliveries: { pending: 0, delivered: 0, failed: 0 } }),
        verification: verdict(failures.NoMatch),
      }),
    ],
    next: null,
  };

  it.effect("waits, and says when it could not be read", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(Locator.attr("data-slot", "loading")).toExist();
      s.loadFailed(
        "sources",
        new Failure({
          reason: "unreachable",
          message: "Durablehooks could not be reached. Try again.",
        }),
      )
        .loaded("failures", { items: [], next: null })
        .loaded("recent", { items: [], next: null });
      s.expect(HtmlLocator.role("alert")).toHaveText(/could not be reached/);
    }),
  );

  it.effect(
    "a failed sender read is unknown, and a successful refresh restores proof",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", { verify: "stripe", secret: sourceSecret() }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loadFailed(
            "recent",
            new Failure({
              reason: "unreachable",
              message: "Cannot load the latest webhook.",
            }),
          );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          /Cannot load the latest webhook/,
        );
        s.expect(Locator.attr("data-step", "address")).toBeAbsent();
        s.expect(Locator.text("Awaiting verification")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "last-from-sender")).toBeAbsent();
        s.loaded("recent", {
          items: [
            new RequestListEntry({
              ...request(4),
              verification: verdict(passed()),
            }),
          ],
          next: null,
        });
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Verified",
        );
        s.expect(Locator.attr("data-slot", "last-from-sender")).toExist();
      }),
  );

  it.effect(
    "a failed sender read still leaves the signing secret form accessible",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("sources", sources(source("stripe", { verify: "stripe" })))
          .loaded("failures", { items: [], next: null })
          .loadFailed(
            "recent",
            new Failure({
              reason: "unreachable",
              message: "Could not load webhooks.",
            }),
          );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          /Could not load webhooks/,
        );
        s.expect(Locator.attr("data-step", "address")).toBeAbsent();
        s.expect(Locator.text("Waiting for Stripe…")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "No secret",
        );
        s.expect(Locator.attr("data-slot", "source-address")).toExist();
        expect(Scene.children(s.view, SecretSection)).toHaveLength(1);
      }),
  );

  it.effect("a source it does not know", () =>
    Effect.gen(function* () {
      const s = yield* open("nothing");
      s.loaded("sources", sources(source("stripe")))
        .loaded("failures", {
          items: [],
          next: null,
        })
        .loaded("recent", { items: [], next: null });
      s.expect(Locator.text("No such source")).toExist();
    }),
  );

  it.effect(
    "a source left out of an overview that lists only the busiest is never said to have sent nothing",
    () =>
      Effect.gen(function* () {
        const s = yield* open("quiet");
        s.loaded(
          "sources",
          new SourcesOverview({ ...sources(source("stripe")), unlisted: 1 }),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.text("No such source")).toBeAbsent();
        s.expect(Locator.text("nothing has come from it")).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "See its requests" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?source=quiet`,
        );
      }),
  );

  it.effect(
    "one that verifies with no secret: what needs doing, the steps, and its last failures",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              counts: { received: 3, failed: 3, held: 3 },
              heldNow: { count: 3, more: false },
            }),
          ),
        )
          .loaded("failures", failedPage)
          .loaded("recent", failedPage);
        // What becomes of its webhooks is said once, in the step that
        // puts it right: no banner repeats the step below it.
        s.expect(Locator.attr("data-slot", "source-alert")).toHaveCount(1);
        s.expect(
          Locator.inside(
            Locator.attr("data-step", "secret"),
            Locator.attr("data-slot", "source-alert"),
          ),
        ).toHaveText("Every webhook is held");
        s.expect(HtmlLocator.role("link", { name: "Set secret" })).toBeAbsent();
        // With no secret to check them with, checking again would fail
        // every one: the button waits for the secret.
        const check = Scene.children(s.view, CheckHeldSection);
        expect(check[0]?.props).toMatchObject({ offered: false });
        s.expect(
          HtmlLocator.role("button", { name: /^Check .* again$/ }),
        ).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "No secret",
        );
        s.expect(Locator.attr("data-step", "address")).toHaveAttribute(
          "data-done",
          "true",
        );
        s.expect(Locator.attr("data-step", "secret")).toHaveAttribute(
          "data-done",
          "false",
        );
        s.expect(Locator.attr("data-step", "verified")).toHaveAttribute(
          "data-done",
          "false",
        );
        s.expect(Locator.text("Set the signing secret")).toExist();
        // The address is said once, under the title: its done step is
        // only its title and its check.
        s.expect(
          Locator.text("https://in.acme.test/in/k3x9/stripe"),
        ).toHaveCount(1);
        // The secret's form is the open step's, where the banner leads;
        // the last step waits for it.
        s.expect(Locator.attr("data-step", "verified")).toHaveAttribute(
          "data-upcoming",
          "true",
        );
        // Its failures, titled for all of them: the count held is the
        // head's and the button's, and each row is marked held or
        // delivered.
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-failures"),
            HtmlLocator.role("heading", { name: "Failed verification" }),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-failures"),
            Locator.attr("data-verdict", "held"),
          ),
        ).toExist();
        // Its facts are what the head does not say.
        s.expect(Locator.text("Held now")).toBeAbsent();
        s.expect(Locator.text("Verifies")).toBeAbsent();
        s.expect(Locator.text("3 received · 3 failed verification")).toExist();
        // One CLI disclosure for the screen, with what its buttons do;
        // no test event, which could not be signed yet.
        const cli = Locator.attr("data-slot", "cli");
        s.expect(Locator.attr("data-slot", "command")).toHaveCount(2);
        for (const command of [
          "dh requests verify --failed --source stripe --local",
          "dh secrets set stripe --local",
        ]) {
          s.expect(Locator.inside(cli, Locator.text(command))).toExist();
        }
        s.expect(
          Locator.text("dh trigger stripe payment_intent.succeeded --local"),
        ).toBeAbsent();
        s.expect(
          Locator.text(
            "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b.",
          ),
        ).toExist();
        s.expect(HtmlLocator.role("link", { name: "See all" })).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?source=stripe&verification=failed`,
        );
        s.expect(Locator.attr("data-slot", "not-verifying")).toBeAbsent();
      }),
  );

  it.effect(
    "a new one: the address and where it goes at Stripe, then the secret's form, in the steps",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("sources", sources(source("stripe", { verify: "stripe" })))
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [], next: null });
        const step = (id: string) => Locator.attr("data-step", id);
        // The address is in its step, with where it goes, and nowhere else.
        s.expect(
          Locator.inside(
            step("address"),
            Locator.text("https://in.acme.test/in/k3x9/stripe"),
          ),
        ).toExist();
        s.expect(
          Locator.text("https://in.acme.test/in/k3x9/stripe"),
        ).toHaveCount(1);
        s.expect(
          Locator.inside(
            step("address"),
            Locator.text("In Stripe: Developers, Webhooks, Add destination"),
          ),
        ).toExist();
        // The last waits for a secret to check with.
        s.expect(step("verified")).toHaveAttribute("data-upcoming", "true");
        s.expect(Locator.text("Waiting for Stripe…")).toBeAbsent();
        // Nothing has come from Stripe: the steps say what to do, and the
        // facts have no empty row for it.
        s.expect(Locator.text("Last from Stripe")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "last-from-sender")).toBeAbsent();
        // No test event before it can be signed.
        expect(Scene.children(s.view, TestEventSection)).toHaveLength(0);
      }),
  );

  it.effect(
    "with a secret and only test events: still waiting for Stripe, and a test event offered",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 1, verified: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", {
            items: [
              new RequestListEntry({
                ...request(4, { test: true }),
                verification: verdict(passed()),
              }),
            ],
            next: null,
          });
        // Waiting for the sender leads; the steps are done with.
        s.expect(Locator.attr("data-slot", "connect-source")).toBeAbsent();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-waiting"),
            HtmlLocator.role("heading", { name: "Waiting for Stripe" }),
          ),
        ).toExist();
        expect(Scene.children(s.view, SourceDelivery)).toHaveLength(0);
        // The test event verified, and is said apart: it never counts.
        s.expect(Locator.attr("data-slot", "test-explanation")).toHaveText(
          /Send a webhook from Stripe/,
        );
        // Nothing from Stripe has verified: the head never says it has.
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
        s.expect(Locator.attr("data-slot", "last-from-sender")).toBeAbsent();
        expect(Scene.children(s.view, TestEventSection)).toHaveLength(1);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "cli"),
            Locator.text("dh trigger stripe payment_intent.succeeded --local"),
          ),
        ).toExist();
      }),
  );

  it.effect(
    "with a secret and a test event the sender's read leaves out: still waiting, and the test said apart",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 1, verified: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          // `origin=sender`: the test event is not in it.
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "source-waiting")).toExist();
        s.expect(Locator.attr("data-slot", "test-explanation")).toHaveText(
          "Test events check your handler. Send a webhook from Stripe to finish setup.",
        );
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
      }),
  );

  // The journey reported: a provider connected by sign-in lands on
  // `#test-event` with its endpoint registered and its secret set, and
  // nothing from it yet. Nothing on the screen may tell the person to add
  // the address at the provider, which would register a second endpoint.
  it.effect(
    "connected by sign-in, nothing from Polar yet: waiting leads, and nothing says to add a second endpoint",
    () =>
      Effect.gen(function* () {
        const s = yield* open("polar");
        s.loaded(
          "sources",
          sources(
            source("polar", {
              verify: "polar",
              secret: { ...sourceSecret("k7q2"), setBy: "durablehooks" },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [], next: null });
        const waiting = Locator.attr("data-slot", "source-waiting");
        s.expect(
          Locator.inside(
            waiting,
            HtmlLocator.role("heading", { name: "Waiting for Polar" }),
          ),
        ).toExist();
        s.expect(Locator.inside(waiting, HtmlLocator.role("status"))).toExist();
        // Not the steps that connect a provider by hand.
        s.expect(Locator.text("Connect Polar")).toBeAbsent();
        s.expect(Locator.text("Add this address")).toBeAbsent();
        s.expect(Locator.text("Add endpoint")).toBeAbsent();
        s.expect(Locator.attr("data-step")).toBeAbsent();
        // The address is said once, under the name.
        s.expect(
          Locator.text("https://in.acme.test/in/k3x9/polar"),
        ).toHaveCount(1);
        // What to check at Polar, folded, true whether it was connected by
        // sign-in or by hand: where its endpoints are listed, never the
        // control that adds one.
        const checks = Locator.attr("data-slot", "sender-checks");
        s.expect(
          Locator.inside(checks, Locator.text("Check the endpoint at Polar")),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-check", "endpoint"),
            Locator.text("One endpoint at Polar sends to this address"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-check", "endpoint"),
            Locator.text("In Polar: Settings, Webhooks"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-check", "secret"),
            Locator.text("Its signing secret ends k7q2"),
          ),
        ).toExist();
        // Nothing is waiting on a test event, which never counts.
        s.expect(Locator.attr("data-slot", "test-explanation")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
        // The test event is there, for the link to open.
        expect(Scene.children(s.view, TestEventSection)).toHaveLength(1);
      }),
  );

  it.effect(
    "a webhook from before the secret was set is held: waiting, and checking it again leads",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const before = new RequestListEntry({
          ...request(1, {
            receivedAt: DateTime.makeUnsafe("2026-11-27T10:30:00Z"),
            held: true,
            deliveries: { pending: 0, delivered: 0, failed: 0 },
          }),
          verification: verdict(failures.NoSecret),
        });
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 1, failed: 1, held: 1 },
              heldNow: { count: 1, more: false },
              lastFailure: {
                requestId: requestId(1),
                at: DateTime.makeUnsafe("2026-11-27T10:30:00Z"),
                reason: "NoSecret",
                held: true,
              },
            }),
          ),
        )
          .loaded("failures", { items: [before], next: null })
          .loaded("recent", { items: [before], next: null });
        // Not failing: the secret came after it. Waiting, with it linked.
        s.expect(Locator.attr("data-slot", "source-rejected")).toBeAbsent();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-waiting"),
            Locator.text("Failed before this secret was set"),
          ),
        ).toExist();
        // What it holds comes straight after, with the way to release it.
        const check = Scene.children(s.view, CheckHeldSection);
        expect(check).toHaveLength(1);
        expect(check[0]?.props).toMatchObject({ held: "1" });
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Held 1",
        );
      }),
  );

  it.effect(
    "with a secret, the newest from Stripe failing: why, beside the step that waits for one to verify",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 2, verified: 1, failed: 1, held: 1 },
            }),
          ),
        )
          .loaded("failures", failedPage)
          .loaded("recent", {
            items: [
              new RequestListEntry({
                ...request(4, { test: true }),
                verification: verdict(passed()),
              }),
              ...failedPage.items,
            ],
            next: null,
          });
        const newest = Locator.attr("data-slot", "newest-from-sender");
        s.expect(newest).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(1)}`,
        );
        s.expect(
          Locator.inside(newest, Locator.attr("data-verdict", "held")),
        ).toExist();
        // Failing now, though the day's counts (a test event verified)
        // would not say so: the sender's newest decides.
        const rejected = Locator.attr("data-slot", "source-rejected");
        s.expect(
          Locator.inside(
            rejected,
            HtmlLocator.role("heading", { name: "Failing verification" }),
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Failing",
        );
        s.expect(Locator.attr("data-slot", "source-waiting")).toBeAbsent();
        // A secret could put it right: the way to the form, which opens.
        s.expect(
          Locator.inside(
            rejected,
            HtmlLocator.role("link", { name: "Roll secret" }),
          ),
        ).toHaveAttribute("href", "#secret");
        // Its failures come straight after, with the way to release them.
        s.expect(Locator.attr("data-slot", "source-failures")).toExist();
      }),
  );

  it.effect(
    "verified, with some held from before: releasing them leads, and the forms only setup needs are folded",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 3, verified: 1, failed: 2, held: 2 },
              heldNow: { count: 2, more: false },
            }),
          ),
        )
          .loaded("failures", failedPage)
          .loaded("recent", {
            items: [
              new RequestListEntry({
                ...request(2),
                verification: verdict(passed()),
              }),
            ],
            next: null,
          });
        s.expect(Locator.attr("data-slot", "source-rejected")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-waiting")).toBeAbsent();
        // Held first, then the verified newest and where it went.
        const failuresCard = Locator.attr("data-slot", "source-failures");
        const deliveryCard = Locator.attr("data-slot", "source-delivery");
        s.expect(failuresCard).toExist();
        s.expect(deliveryCard).toExist();
        const [first, second] = Locator.all(
          s.root,
          Locator.attr("data-slot", /^source-(failures|delivery)$/),
        ).map(Locator.textOf);
        expect(first).toMatch(/^Failed verification/);
        expect(second).toMatch(/^Last from Stripe/);
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Held 2",
        );
        const check = Scene.children(s.view, CheckHeldSection);
        expect(check).toHaveLength(1);
        expect(check[0]?.props).toMatchObject({ held: "2" });
        // Nothing of setting it up leads a source that works: the forms
        // fold away in their sections, and there is nothing to check.
        expect(Scene.children(s.view, SecretSection)).toHaveLength(1);
        expect(Scene.children(s.view, TestEventSection)).toHaveLength(1);
        s.expect(Locator.attr("data-slot", "sender-checks")).toBeAbsent();
      }),
  );

  it.effect(
    "a source on a laptop offers the right listener command even before the first request",
    () =>
      Effect.gen(function* () {
        const s = yield* open("stripe", false);
        s.loaded(
          "sources",
          sources(
            source("stripe", { verify: "stripe", secret: sourceSecret() }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded(
            "routing",
            routing({
              destinations: {
                billing: { url: "http://localhost:3000/hook", via: "listen" },
              },
              connections: [{ source: "stripe", destination: "billing" }],
            }),
          );
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Enforced",
        );
        s.expect(
          HtmlLocator.role("link", { name: "Signing secret for billing" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/connections#destination-billing`,
        );
        s.expect(Locator.text("billing via dh listen")).toExist();
        s.expect(
          Locator.text(
            `export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination billing -e ${environmentId})"`,
          ),
        ).toExist();
        s.expect(Locator.text(`dh listen -e ${environmentId}`)).toExist();
        s.loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
        s.loaded("routing", routing());
        s.expect(Locator.text(`dh listen -e ${environmentId}`)).toBeAbsent();
      }),
  );

  it.effect(
    "connected: no steps, and the newest from Stripe with where its deliveries stand",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 1, verified: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", {
            items: [
              new RequestListEntry({
                ...request(2),
                verification: verdict(passed()),
              }),
            ],
            next: null,
          });
        s.expect(Locator.attr("data-slot", "connect-source")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Verified",
        );
        const proof = Scene.children(s.view, SourceDelivery);
        expect(proof).toHaveLength(1);
        expect(proof[0]?.props).toMatchObject({
          environmentId,
          requestId: requestId(2),
          source: "stripe",
          destinations: ["billing"],
        });
        const last = Locator.attr("data-slot", "last-from-sender");
        s.expect(last).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(2)}`,
        );
        s.expect(
          Locator.inside(last, Locator.attr("data-verdict", "verified")),
        ).toExist();
        s.expect(
          Locator.inside(last, Locator.text("2 of 2 delivered")),
        ).toExist();
        s.expect(
          Locator.text("https://in.acme.test/in/k3x9/stripe"),
        ).toHaveCount(1);
      }),
  );

  it.effect(
    "verified once, then one not checked while its check was off: still connected, and the newest never called verified",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 2, verified: 1, unchecked: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          // As `SourceEvents` reads it: the newest from Stripe, then the
          // older verified one that proves the setup.
          .loaded("recent", {
            items: [
              new RequestListEntry({ ...request(3), verification: null }),
              new RequestListEntry({
                ...request(2),
                verification: verdict(passed()),
              }),
            ],
            next: null,
          });
        s.expect(Locator.attr("data-slot", "connect-source")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Verified",
        );
        // Last from Stripe is the one not checked, with no verdict: its
        // apps' responses are not offered as proof of the signature.
        const last = Locator.attr("data-slot", "last-from-sender");
        s.expect(last).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(3)}`,
        );
        s.expect(
          Locator.inside(last, Locator.attr("data-verdict")),
        ).toBeAbsent();
        // What the app answered stays, as the newest's own card, under the
        // state; nothing in it calls the request verified.
        expect(Scene.children(s.view, SourceDelivery)).toHaveLength(1);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-delivery"),
            Locator.attr("data-verdict", "verified"),
          ),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "only faults sent on purpose: waiting, never Failing or Held, and the test failures kept as history at the foot",
    () =>
      Effect.gen(function* () {
        const s = yield* open("polar");
        const faulted = (index: number) =>
          new RequestListEntry({
            ...request(index, {
              test: true,
              deliveries: { pending: 0, delivered: 0, failed: 0 },
            }),
            verification: verdict(failures.NoMatch, "enforce", "polar"),
          });
        s.loaded(
          "sources",
          sources(
            source("polar", {
              verify: "polar",
              secret: sourceSecret("k7q2"),
              // The day's counts include them: everything failed.
              counts: { received: 2, failed: 2, held: 2 },
              heldNow: { count: 2, more: false },
            }),
          ),
        )
          .loaded("failures", { items: [faulted(2), faulted(1)], next: null })
          // `origin=sender`: nothing from Polar.
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
        s.expect(Locator.attr("data-slot", "source-rejected")).toBeAbsent();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-waiting"),
            HtmlLocator.role("heading", { name: "Waiting for Polar" }),
          ),
        ).toExist();
        // Still there, each marked a test, after what setup needs, not
        // leading it as the work.
        const order = Locator.all(
          s.root,
          Locator.attr(
            "data-slot",
            /^(source-waiting|send-test-event|source-failures)$/,
          ),
        ).map(Locator.textOf);
        // The test event's section, a child, is drawn between them.
        expect(order).toHaveLength(2);
        expect(order[0]).toMatch(/^Waiting for Polar/);
        expect(order[1]).toMatch(/^Failed verification/);
        expect(Scene.children(s.view, TestEventSection)).toHaveLength(1);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-failures"),
            Locator.attr("data-slot", "test-event"),
          ),
        ).toHaveCount(2);
      }),
  );

  it.effect(
    "verified, then the secret rolled with no overlap: waiting again, with the old success kept as history",
    () =>
      Effect.gen(function* () {
        const s = yield* open("renewals");
        const old = new RequestListEntry({
          ...request(2, {
            source: "renewals",
            receivedAt: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
          }),
          verification: verdict(passed()),
        });
        s.loaded(
          "sources",
          sources(
            source("renewals", {
              verify: "stripe",
              // Rolled at 11:00 to the one ending b7e1, keeping none.
              secret: sourceSecret("b7e1"),
              counts: { received: 1, verified: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [old], next: null });
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Awaiting verification",
        );
        const waiting = Locator.attr("data-slot", "source-waiting");
        s.expect(
          Locator.inside(
            waiting,
            Locator.text(
              "Verified with ending 9f2c, before this secret was set",
            ),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            waiting,
            Locator.attr("data-slot", "newest-from-sender"),
          ),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(2)}`,
        );
        // What the app answered stays, below the state that says it proves
        // nothing of the new secret.
        expect(Scene.children(s.view, SourceDelivery)).toHaveLength(1);
        const [lead, delivered] = Locator.all(
          s.root,
          Locator.attr("data-slot", /^source-(waiting|delivery)$/),
        ).map(Locator.textOf);
        expect(lead).toMatch(/^Waiting for Stripe/);
        expect(delivered).toMatch(/^Last from Stripe/);
        s.expect(
          Locator.inside(
            Locator.attr("data-check", "secret"),
            Locator.text("Its signing secret ends b7e1"),
          ),
        ).toExist();
      }),
  );

  it.effect(
    "rolled keeping the old one, and Stripe still signing with it: said apart, with until when",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const until = DateTime.makeUnsafe("2026-11-28T11:00:00Z");
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret("b7e1", [
                {
                  lastFour: "9f2c",
                  setAt: DateTime.makeUnsafe("2026-11-20T11:00:00Z"),
                  setBy: "anyone",
                  acceptedUntil: until,
                },
              ]),
              counts: { received: 1, verified: 1 },
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", {
            items: [
              new RequestListEntry({
                ...request(1),
                verification: verdict(
                  passed(
                    new KeyLabel({ lastFour: "9f2c", standing: "previous" }),
                  ),
                ),
              }),
            ],
            next: null,
          });
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Previous secret",
        );
        const card = Locator.attr("data-slot", "source-previous");
        s.expect(
          Locator.inside(
            card,
            HtmlLocator.role("heading", {
              name: "Signed with the previous secret",
            }),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            card,
            Locator.text("Verified with previous ending 9f2c"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "previous-until")).toHaveText(
          `Accepted until ${Format.moment(until)}. Give Stripe the secret ending b7e1 before then.`,
        );
        // What the app answered stays, below the state.
        expect(Scene.children(s.view, SourceDelivery)).toHaveLength(1);
      }),
  );

  it.effect(
    "verified, then a newer one with a wrong signature: stopped verifying, said once, and the older failures listed below",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const wrong = new RequestListEntry({
          ...request(3, {
            deliveries: { pending: 0, delivered: 0, failed: 0 },
          }),
          verification: verdict(failures.NoMatch),
        });
        const older = new RequestListEntry({
          ...request(1, {
            deliveries: { pending: 0, delivered: 0, failed: 0 },
          }),
          verification: verdict(failures.MissingHeader),
        });
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              counts: { received: 3, verified: 1, failed: 2, held: 2 },
              heldNow: { count: 2, more: false },
            }),
          ),
        )
          .loaded("failures", { items: [wrong, older], next: null })
          .loaded("recent", {
            items: [
              wrong,
              new RequestListEntry({
                ...request(2),
                verification: verdict(passed()),
              }),
            ],
            next: null,
          });
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-rejected"),
            HtmlLocator.role("heading", { name: "Stopped verifying" }),
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "source-standing")).toHaveText(
          "Failing",
        );
        // The reason the lead gives is not a row again below it.
        const reason =
          "No signature matched the secret ending 9f2c, nor the previous one ending 1a2b.";
        s.expect(Locator.text(reason)).toHaveCount(1);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-failures"),
            HtmlLocator.role("row"),
          ),
        ).toHaveCount(1);
        // One way to the secret's form in the lead; the card's toggle is
        // named for managing it.
        s.expect(HtmlLocator.role("link", { name: "Roll secret" })).toHaveCount(
          1,
        );
        s.expect(
          HtmlLocator.role("button", { name: "Roll secret" }),
        ).toBeAbsent();
      }),
  );

  test("offers a test event only once it can be signed", () => {
    expect(signable(source("stripe"))).toBe(true);
    expect(signable(source("stripe", { verify: "stripe" }))).toBe(false);
    expect(
      signable(source("stripe", { verify: "stripe", secret: sourceSecret() })),
    ).toBe(true);
  });

  it.effect(
    "one in report mode: what fails is delivered anyway, and how to enforce",
    () =>
      Effect.gen(function* () {
        const s = yield* open("payments");
        s.loaded(
          "sources",
          sources(
            source("payments", {
              verify: "github",
              mode: "report",
              secret: sourceSecret(),
            }),
          ),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "report-mode")).toHaveText(
          /Hold failures/,
        );
        s.expect(
          Locator.text('  sources: { "payments": { verify: "github" } },'),
        ).toExist();
        s.expect(Locator.text("dh apply --local")).toExist();
        s.expect(Locator.attr("data-slot", "check-held")).toBeAbsent();
      }),
  );

  it.effect(
    "one that does not verify: what to add to the config file, and the command",
    () =>
      Effect.gen(function* () {
        const s = yield* open("stripe", false);
        s.loaded("sources", sources(source("stripe")))
          .loaded("failures", {
            items: [],
            next: null,
          })
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "not-verifying")).toExist();
        s.expect(
          Locator.text('  sources: { "stripe": { verify: "stripe" } },'),
        ).toExist();
        s.expect(Locator.text(`dh apply -e ${environmentId}`)).toExist();
        s.expect(Locator.attr("data-slot", "connect-source")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "source-failures")).toBeAbsent();
      }),
  );

  it.effect(
    "one that stopped verifying keeps what it held, and the way to release it",
    () =>
      Effect.gen(function* () {
        const s = yield* open("stripe", false);
        s.loaded(
          "sources",
          sources(source("stripe", { heldNow: { count: 3, more: false } })),
        )
          .loaded("failures", { items: [], next: null })
          .loaded("recent", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "not-verifying")).toExist();
        s.expect(Locator.attr("data-slot", "source-failures")).toExist();
        // How many is the button's; the command beside the others.
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "cli"),
            Locator.text(
              `dh requests verify --failed --source stripe -e ${environmentId}`,
            ),
          ),
        ).toExist();
      }),
  );
});

describe("a source's secret", () => {
  const props = {
    environmentId,
    source: "stripe",
    verify: source("stripe", { verify: "stripe" }).verify,
    secret: null,
    now,
    pushed: false,
  };
  const summary = new SecretSummary({
    kind: "source",
    name: "stripe",
    lastFour: "4e1a",
    setAt: now,
    setBy: "anyone",
    previous: [],
  });

  it.effect(
    "in a setup step: no card of its own, and where Stripe shows the secret said outright",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SecretSectionNoDeps, {
          ...props,
          embedded: true,
        });
        s.expect(Locator.attr("data-slot", "secret-where")).toHaveText(
          "In Stripe: Developers, Webhooks, your endpoint, Signing secret",
        );
        // The step's title heads it: no heading of its own.
        s.expect(HtmlLocator.role("heading")).toBeAbsent();
        s.expect(HtmlLocator.label("Signing secret")).toHaveAttribute(
          "type",
          "password",
        );
        s.expect(Locator.attr("id", "secret")).toExist();
        // The same form, read on submit as a redacted secret.
        s.fire(Locator.attr("data-slot", "secret-form"), "submit", {
          entries: [["secret", "whsec_right"]],
        }).expectExact(SetSourceSecret);
        const args = s.pending[0]?.command.args as {
          readonly secret: Redacted.Redacted<string>;
        };
        expect(Redacted.isRedacted(args.secret)).toBe(true);
        expect(Redacted.value(args.secret)).toBe("whsec_right");
        s.resolve(
          SetSourceSecret,
          SecretSectionMessage.SucceededSetSecret({ summary }),
        );
        // Live updates can take a moment. Never offer a second first set
        // or contradict the page's old "No secret" in the meantime.
        s.expect(Locator.attr("data-slot", "secret-form")).toBeAbsent();
        s.expect(HtmlLocator.role("status")).toHaveText(
          "Refreshing verification…",
        );
        s.click(HtmlLocator.role("button", { name: "Refresh" })).expectExact(
          RefreshVerification,
        );
        s.resolve(RefreshVerification, Component.noop);
        s.expect(Locator.attr("data-slot", "secret-form")).toBeAbsent();
      }),
  );

  it.effect(
    "ignores a second setup submission while the parent refreshes",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SecretSectionNoDeps, {
          ...props,
          embedded: true,
        });
        const submit = SecretSectionMessage.SubmittedSecretForm({
          secret: Redacted.make("whsec_right"),
          keepSeconds: 0,
        });
        story.send(submit).expectExact(SetSourceSecret);
        story.resolve(
          SetSourceSecret,
          SecretSectionMessage.SucceededSetSecret({ summary }),
        );
        story.send(submit).expectNone();
      }),
  );

  it.effect("sets it from the form, read on submit as a redacted secret", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretSectionNoDeps, props);
      // With none, the form is the card: the screen's head says it.
      s.expect(Locator.text("No secret")).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: "Remove" })).toBeAbsent();
      s.fire(Locator.attr("data-slot", "secret-form"), "submit", {
        entries: [["secret", "whsec_right"]],
      }).expectExact(SetSourceSecret);
      const args = s.pending[0]?.command.args as {
        readonly secret: Redacted.Redacted<string>;
        readonly keepPreviousSeconds: number;
      };
      expect(Redacted.isRedacted(args.secret)).toBe(true);
      expect(Redacted.value(args.secret)).toBe("whsec_right");
      expect(args.keepPreviousSeconds).toBe(0);
      s.resolve(
        SetSourceSecret,
        SecretSectionMessage.SucceededSetSecret({ summary }),
      );
      s.expect(HtmlLocator.role("status")).toHaveText(
        /Secret set · ending 4e1a/,
      );
      // The command is the screen's CLI disclosure's, not the card's.
      s.expect(Locator.attr("data-slot", "command")).toBeAbsent();
    }),
  );

  it.effect("rolls it, keeping the old one as long as was chosen", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SecretSectionNoDeps, {
        ...props,
        secret: sourceSecret(),
        pushed: false,
      });
      story
        .send(
          SecretSectionMessage.SubmittedSecretForm({
            secret: Redacted.make("whsec_new"),
            keepSeconds: 86_400,
          }),
        )
        .expectExact(SetSourceSecret);
      expect(story.pending[0]?.command.args).toMatchObject({
        source: "stripe",
        keepPreviousSeconds: 86_400,
      });
      const rolled = new SecretSummary({
        ...summary,
        previous: [
          new PreviousSecret({
            lastFour: "9f2c",
            setAt: now,
            setBy: "anyone",
            acceptedUntil: DateTime.add(now, { days: 1 }),
          }),
        ],
      });
      story
        .resolve(
          SetSourceSecret,
          SecretSectionMessage.SucceededSetSecret({ summary: rolled }),
        )
        .expectExact(HtmlCommand.Focus);
      story.resolve(HtmlCommand.Focus, { found: true });
      expect(story.model.secretsSet).toBe(1);
      // The Model keeps what the answer said, and the view words it.
      expect(story.model.done).toEqual({
        _tag: "Set",
        name: "stripe",
        lastFour: "4e1a",
        previous: [
          { lastFour: "9f2c", acceptedUntil: DateTime.add(now, { days: 1 }) },
        ],
        verifies: true,
      });
      expect(story.model.done && doneText(story.model.done)).toBe(
        `Secret rolled · ending 4e1a · previous ending 9f2c accepted until ${Format.moment(DateTime.add(now, { days: 1 }))}`,
      );
    }),
  );

  it.effect(
    "refuses an empty or padded secret without asking, and says the API's refusals",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SecretSectionNoDeps, props);
        story.send(
          SecretSectionMessage.SubmittedSecretForm({
            secret: Redacted.make(" whsec_x"),
            keepSeconds: 0,
          }),
        );
        story.expectNone();
        expect(story.model.error).toMatch(/starts or ends with a space/);
        story
          .send(
            SecretSectionMessage.SubmittedSecretForm({
              secret: Redacted.make("nope"),
              keepSeconds: 0,
            }),
          )
          .expectExact(SetSourceSecret);
        story.resolve(
          SetSourceSecret,
          SecretSectionMessage.FailedSetSecret({
            message:
              "That secret cannot be used: a Stripe secret starts with whsec_.",
          }),
        );
        expect(story.model.error).toBe(
          "That secret cannot be used: a Stripe secret starts with whsec_.",
        );
      }),
  );

  it.effect(
    "once set, its form is folded behind Manage secret, which keeps focus, and a link to #secret opens it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SecretSectionNoDeps, {
          ...props,
          secret: sourceSecret(),
        });
        const manage = HtmlLocator.role("button", { name: "Manage secret" });
        // The state is what shows: which, and when.
        s.expect(Locator.text("9f2c")).toExist();
        s.expect(Locator.attr("data-slot", "secret-form")).toBeAbsent();
        s.expect(HtmlLocator.role("button", { name: "Remove" })).toBeAbsent();
        s.expect(HtmlLocator.label("New signing secret")).toBeAbsent();
        s.expect(manage).toHaveAttribute("aria-expanded", "false");
        // Opened, focus goes to the new secret's field, which is empty:
        // nothing is shown, and the toggle stays and says it is open.
        s.click(manage).expectExact(HtmlCommand.Focus);
        expect(s.pending[0]?.command.args).toMatchObject({
          ref: { name: "SourceSecretInput" },
        });
        s.resolve(HtmlCommand.Focus, { found: true });
        s.expect(Locator.attr("data-slot", "secret-form")).toExist();
        s.expect(HtmlLocator.label("New signing secret")).toHaveAttribute(
          "type",
          "password",
        );
        s.expect(manage).toHaveAttribute("aria-expanded", "true");
        s.expect(manage).toHaveAttribute("aria-controls", "source-secret-form");
        s.expect(Locator.attr("id", "source-secret-form")).toExist();
        s.expect(HtmlLocator.role("button", { name: "Remove" })).toExist();
        // Cancel goes with the form: focus goes back to the toggle.
        s.click(HtmlLocator.role("button", { name: "Cancel" })).expectExact(
          HtmlCommand.Focus,
        );
        expect(s.pending[0]?.command.args).toMatchObject({
          ref: { name: "ManageSourceSecret" },
        });
        s.resolve(HtmlCommand.Focus, { found: true });
        s.expect(Locator.attr("data-slot", "secret-form")).toBeAbsent();
        s.expect(manage).toHaveAttribute("aria-expanded", "false");
        // The toggle closes it too, and focus is already on it.
        s.click(manage).expectExact(HtmlCommand.Focus);
        s.resolve(HtmlCommand.Focus, { found: true });
        s.click(manage).expectNone();
        s.expect(Locator.attr("data-slot", "secret-form")).toBeAbsent();
        // Followed from Connections' Set secret: open, and nothing set.
        s.subscription(
          'linked:"secret"',
          SecretSectionMessage.LinkedSecret(),
        ).expectNone();
        s.expect(Locator.attr("data-slot", "secret-form")).toExist();
        s.expect(Locator.attr("id", "secret")).toExist();
      }),
  );

  it.effect("removes it only once asked, and confirmed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretSectionNoDeps, {
        ...props,
        secret: sourceSecret(),
        pushed: false,
      });
      s.expect(Locator.text("Remove stripe's secret?")).toBeAbsent();
      s.click(
        HtmlLocator.role("button", { name: "Manage secret" }),
      ).expectExact(HtmlCommand.Focus);
      s.resolve(HtmlCommand.Focus, { found: true });
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectNone();
      s.expect(Locator.text("Remove stripe's secret?")).toExist();
      s.click(
        HtmlLocator.role("button", { name: "Remove secret" }),
      ).expectExact(RemoveSourceSecret);
      s.resolve(
        RemoveSourceSecret,
        SecretSectionMessage.CompletedRemoveSecret({ message: null }),
      );
      s.expect(HtmlLocator.role("status")).toHaveText(/Secret removed/);
    }),
  );

  it.effect("never sets and removes it at once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretSectionNoDeps, {
        ...props,
        secret: sourceSecret(),
        pushed: false,
      });
      // A remove asked before the set began is not run while it runs.
      s.click(
        HtmlLocator.role("button", { name: "Manage secret" }),
      ).expectExact(HtmlCommand.Focus);
      s.resolve(HtmlCommand.Focus, { found: true });
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectNone();
      s.fire(Locator.attr("data-slot", "secret-form"), "submit", {
        entries: [["secret", "whsec_new"]],
      }).expectExact(SetSourceSecret);
      s.keepPending(SetSourceSecret);
      s.click(
        HtmlLocator.role("button", { name: "Remove secret" }),
      ).expectExact(SetSourceSecret);
      // Nor is Remove offered while it runs.
      s.expect(HtmlLocator.role("button", { name: "Remove" })).toBeAbsent();
      s.resolve(
        SetSourceSecret,
        SecretSectionMessage.SucceededSetSecret({ summary }),
      ).expectExact(HtmlCommand.Focus);
      // Set, the form folds again, and Remove with it; focus goes back to
      // the toggle, as the button pressed went with the form.
      expect(s.pending[0]?.command.args).toMatchObject({
        ref: { name: "ManageSourceSecret" },
      });
      s.resolve(HtmlCommand.Focus, { found: true });
      s.expect(HtmlLocator.role("button", { name: "Remove" })).toBeAbsent();
      s.click(
        HtmlLocator.role("button", { name: "Manage secret" }),
      ).expectExact(HtmlCommand.Focus);
      s.resolve(HtmlCommand.Focus, { found: true });
      s.expect(HtmlLocator.role("button", { name: "Remove" })).toExist();
      // And a set is not run while a remove runs.
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectNone();
      s.click(
        HtmlLocator.role("button", { name: "Remove secret" }),
      ).expectExact(RemoveSourceSecret);
      s.keepPending(RemoveSourceSecret);
      s.fire(Locator.attr("data-slot", "secret-form"), "submit", {
        entries: [["secret", "whsec_other"]],
      }).expectExact(RemoveSourceSecret);
      s.resolve(
        RemoveSourceSecret,
        SecretSectionMessage.CompletedRemoveSecret({ message: null }),
      );
    }),
  );
});

describe("sending a test event", () => {
  const props = {
    environmentId,
    source: "stripe",
    verify: source("stripe", { verify: "stripe" }).verify,
    recipients: [{ name: "billing", listen: false }],
    pushed: false,
  };
  const form = Locator.attr("data-slot", "test-event-form");
  const payload = (name: string) =>
    Locator.inside(
      Locator.attr("data-slot", "test-payload"),
      HtmlLocator.role("radio", { name }),
    );
  const consequence = Locator.attr("data-slot", "test-consequence");

  it.effect(
    "folded until asked: its head or a link to #test-event opens it, and opening sends nothing",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        const section = Locator.attr("data-slot", "send-test-event");
        s.expect(section).toHaveAttribute("id", "test-event");
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "test-event-toggle"),
            HtmlLocator.role("heading", { name: "Send test event" }),
          ),
        ).toExist();
        const story = yield* Story.make(TestEventSectionNoDeps, props);
        expect(story.model.open).toBe(false);
        // Where a provider's sign-in lands.
        story
          .subscription(
            'linked:"test-event"',
            TestEventSectionMessage.LinkedTestEvent(),
          )
          .expectNone();
        expect(story.model.open).toBe(true);
        story
          .send(TestEventSectionMessage.ToggledTestEvent({ open: false }))
          .expectNone();
        expect(story.model.open).toBe(false);
      }),
  );

  it.effect(
    "offers the provider's events and the faults its scheme can fail",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.expect(
          HtmlLocator.role("option", { name: /^payment_intent\.succeeded/ }),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("name", "fault"),
            HtmlLocator.role("radio"),
          ),
        ).toBeAbsent();
        s.expect(Locator.attr("name", "fault")).toHaveCount(5);
        s.expect(Locator.attr("data-slot", "command")).toBeAbsent();

        const github = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          verify: source("github", { verify: "github" }).verify,
        });
        // GitHub signs no time: nothing to make stale.
        github.expect(Locator.attr("name", "fault")).toHaveCount(4);

        const plain = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          verify: null,
        });
        plain.expect(Locator.attr("name", "fault")).toBeAbsent();
        plain.expect(HtmlLocator.role("combobox")).toBeAbsent();
        // With no events of its own, the built-in choice is the sample.
        plain.expect(payload("Sample")).toExist();
        plain.expect(payload("Custom body")).toExist();
      }),
  );

  it.effect(
    "what is sent is one explicit choice: a built-in event by default, the body field hidden and disabled",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.expect(payload("Built-in event")).toBeChecked();
        s.expect(payload("Custom body")).toBeChecked(false);
        s.expect(Locator.attr("data-slot", "custom-body")).toHaveAttribute(
          "hidden",
          "",
        );
        s.expect(Locator.attr("name", "body")).toBeDisabled();
        s.click(payload("Custom body")).expectNone();
        s.expect(
          Locator.and(
            Locator.attr("data-slot", "custom-body"),
            Locator.not(Locator.attr("hidden")),
          ),
        ).toExist();
        s.expect(Locator.attr("name", "body")).toHaveAttribute("required", "");
        s.expect(HtmlLocator.label("Body")).toExist();
        // The event is not offered beside a custom body: one choice is sent.
        s.expect(HtmlLocator.role("combobox")).toBeAbsent();
        s.expect(Locator.attr("name", "event")).toBeDisabled();
        s.click(payload("Built-in event")).expectNone();
        s.expect(Locator.attr("name", "event")).toBeDisabled(false);
        s.expect(Locator.attr("name", "body")).toBeDisabled();
      }),
  );

  // The journey reported on #132: a custom body sent, the custom body
  // folded, another event chosen, and the old body sent again.
  it.effect(
    "switching between a custom body and an event sends only what is chosen, before and after the first send",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          source: "polar",
          verify: source("polar", { verify: "polar" }).verify,
        });
        const old = '{"type":"subscription.active","distinct_id":"ui_1"}';
        const sentPayload = () =>
          (s.pending[0]?.command.args as { readonly payload: unknown }).payload;
        // Chosen before anything is sent: an event, though a body is
        // still in its hidden field, is the event alone.
        s.click(payload("Custom body")).expectNone();
        s.click(payload("Built-in event")).expectNone();
        s.fire(form, "submit", {
          entries: [
            ["event", "subscription.canceled"],
            ["body", old],
          ],
        }).expectExact(SendTestEvent);
        expect(sentPayload()).toEqual({
          _tag: "Event",
          event: "subscription.canceled",
        });
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "subscription.canceled",
            received: testEvent(verdict(passed(), "enforce", "polar")),
          }),
        );
        // A custom body, sent as typed and redacted.
        s.click(payload("Custom body")).expectNone();
        s.expect(Locator.attr("data-slot", "test-result")).toBeAbsent();
        s.fire(form, "submit", {
          entries: [
            ["event", "subscription.canceled"],
            ["body", old],
          ],
        }).expectExact(SendTestEvent);
        const custom = sentPayload() as {
          readonly _tag: string;
          readonly body: Redacted.Redacted<string>;
        };
        expect(custom._tag).toBe("Custom");
        expect(Redacted.value(custom.body)).toBe(old);
        expect(JSON.stringify(s.pending[0]?.command.args)).not.toContain(
          "ui_1",
        );
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "custom",
            received: testEvent(verdict(passed(), "enforce", "polar")),
          }),
        );
        s.expect(Locator.attr("data-slot", "test-sent-as")).toHaveText(
          `Custom body as ${requestId(7)}`,
        );
        // Then back to an event, after the first custom send: the old body
        // is never sent with it.
        s.click(payload("Built-in event")).expectNone();
        s.expect(Locator.attr("name", "body")).toBeDisabled();
        s.fire(form, "submit", {
          entries: [
            ["event", "subscription.canceled"],
            ["body", old],
          ],
        }).expectExact(SendTestEvent);
        expect(sentPayload()).toEqual({
          _tag: "Event",
          event: "subscription.canceled",
        });
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "subscription.canceled",
            received: testEvent(verdict(passed(), "enforce", "polar")),
          }),
        );
      }),
  );

  it.effect(
    "a custom body left empty is refused, never replaced by a sample",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(TestEventSectionNoDeps, props);
        story
          .send(TestEventSectionMessage.ChosePayload({ kind: "custom" }))
          .expectNone();
        story
          .send(
            TestEventSectionMessage.SubmittedTestEvent({
              payload: { _tag: "Custom", body: Redacted.make("  ") },
              fault: "",
            }),
          )
          .expectNone();
        expect(story.model.error).toBe(
          "Enter a body, or choose a built-in event.",
        );
        // A message drawn for the other choice, or another fault, is not
        // what the person sees now: nothing is sent.
        story
          .send(
            TestEventSectionMessage.SubmittedTestEvent({
              payload: { _tag: "Event", event: "invoice.paid" },
              fault: "",
            }),
          )
          .expectNone();
        story
          .send(
            TestEventSectionMessage.SubmittedTestEvent({
              payload: { _tag: "Custom", body: Redacted.make("{}") },
              fault: "stale",
            }),
          )
          .expectNone();
        // Its Model never holds what was typed: only which was chosen.
        expect(JSON.stringify(story.model)).not.toContain("{}");
        expect(story.model.payload).toBe("custom");
      }),
  );

  it.effect(
    "says before it is sent where it goes, by name, or that it goes nowhere or is held",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          recipients: [
            { name: "billing", listen: false },
            { name: "app", listen: true },
          ],
        });
        s.expect(consequence).toHaveText(
          /^Delivers to billing, app via dh listen/,
        );
        s.expect(consequence).toHaveText(/x-durablehooks-test: true/);
        s.expect(
          Locator.text("Delivered to connected destinations"),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Send test event" }),
        ).toHaveAttribute("aria-describedby", "test-consequence");
        // A fault under enforce is held: delivered nowhere.
        s.click(
          HtmlLocator.role("radio", { name: "Wrong secret" }),
        ).expectNone();
        s.expect(consequence).toHaveText(
          "Held · fails verification, delivered nowhere",
        );
        // The fault chosen is the one sent.
        s.fire(form, "submit", {
          entries: [["event", "invoice.paid"]],
        }).expectExact(SendTestEvent);
        expect(s.pending[0]?.command.args).toMatchObject({
          fault: "wrong-secret",
        });
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.FailedSendTestEvent({ message: "offline" }),
        );

        const report = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          verify: source("stripe", { verify: "stripe", mode: "report" }).verify,
        });
        report
          .click(HtmlLocator.role("radio", { name: "Tampered" }))
          .expectNone();
        report
          .expect(consequence)
          .toHaveText(/^Fails verification, delivered anyway to billing/);

        const nowhere = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          recipients: [],
        });
        nowhere
          .expect(consequence)
          .toHaveText("Not routed · stored, delivered nowhere");
      }),
  );

  it.effect(
    "never promises a tampered event is held where the check does not sign the body",
    () =>
      Effect.gen(function* () {
        const gitlab = source("gitlab", { verify: "gitlab" }).verify;
        const basic = verifyOf(Presets.resolve({ as: "basic" }));
        const stripe = source("stripe", { verify: "stripe" }).verify;
        if (gitlab === null || basic === null || stripe === null) {
          throw new Error("fixtures");
        }
        // Only an HMAC signs the body; a token or Basic check still passes.
        expect(failsCheck(stripe, "tampered")).toBe(true);
        expect(failsCheck(gitlab, "tampered")).toBe(false);
        expect(failsCheck(basic, "tampered")).toBe(false);
        // Every other fault fails whatever the check.
        for (const fault of ["unsigned", "wrong-secret"] as const) {
          expect(failsCheck(gitlab, fault)).toBe(true);
          expect(failsCheck(basic, fault)).toBe(true);
        }
        const recipients = [{ name: "billing", listen: false }];
        expect(
          consequenceOf({ recipients, verify: gitlab, fault: "tampered" }),
        ).toEqual({ _tag: "Delivers", anyway: false, passes: true });
        expect(
          consequenceOf({ recipients, verify: gitlab, fault: "unsigned" }),
        ).toEqual({ _tag: "Held" });
        expect(
          consequenceOf({ recipients: [], verify: gitlab, fault: "tampered" }),
        ).toEqual({ _tag: "Nowhere" });

        const s = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          source: "gitlab",
          verify: gitlab,
        });
        s.click(HtmlLocator.role("radio", { name: "Tampered" })).expectNone();
        s.expect(consequence).toHaveText(/^Delivers to billing/);
        s.expect(Locator.attr("data-slot", "test-fault-passes")).toHaveText(
          /does not sign the body, so a tampered event still passes/,
        );
        s.expect(consequence).toHaveText(/x-durablehooks-test: true/);
        // GitLab has no tolerance, so it is never offered Stale.
        s.expect(HtmlLocator.role("radio", { name: "Stale" })).toBeAbsent();
      }),
  );

  it.effect(
    "refuses a fault the form no longer offers, rather than send or drop it",
    () =>
      Effect.gen(function* () {
        // Chosen while the source had a tolerance; the form now offers no
        // Stale, as when routing changes while it is open.
        const gitlab = source("gitlab", { verify: "gitlab" }).verify;
        const story = yield* Story.make(TestEventSectionNoDeps, {
          ...props,
          source: "gitlab",
          verify: gitlab,
        });
        story
          .send(TestEventSectionMessage.ChoseFault({ fault: "stale" }))
          .expectNone();
        story
          .send(
            TestEventSectionMessage.SubmittedTestEvent({
              payload: { _tag: "Event", event: "push" },
              fault: "stale",
            }),
          )
          .expectNone();
        expect(story.model.fault).toBe("");
        expect(story.model.error).toBe(
          "That fault no longer applies. Check the form, then send again.",
        );
        // Sent again, it goes with no fault.
        story
          .send(
            TestEventSectionMessage.SubmittedTestEvent({
              payload: { _tag: "Event", event: "push" },
              fault: "",
            }),
          )
          .expectExact(SendTestEvent);
        expect(story.pending[0]?.command.args).toMatchObject({ fault: null });
        story.resolve(
          SendTestEvent,
          TestEventSectionMessage.FailedSendTestEvent({ message: "offline" }),
        );
      }),
  );

  it.effect(
    "sends one with no fault, and shows its verdict as a request's",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.fire(form, "submit", {
          entries: [["event", "invoice.paid"]],
        }).expectExact(SendTestEvent);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          provider: "stripe",
          payload: { _tag: "Event", event: "invoice.paid" },
          fault: null,
          pushed: false,
        });
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "invoice.paid",
            received: testEvent(verdict(passed())),
          }),
        );
        s.expect(Locator.attr("data-slot", "test-result")).toHaveText(
          /Test event sent · 1 delivery/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Open the request" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(7)}`,
        );
        s.expect(Locator.attr("data-slot", "check-steps")).toExist();
      }),
  );

  it.effect("a custom test body stays private in command diagnostics", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
      s.click(payload("Custom body")).expectNone();
      s.fire(form, "submit", {
        entries: [["body", "sensitive-payload"]],
      }).expectExact(SendTestEvent);
      const args = s.pending[0]?.command.args;
      expect(JSON.stringify(args)).not.toContain("sensitive-payload");
      expect(args).toMatchObject({
        payload: { _tag: "Custom", body: Redacted.make("sensitive-payload") },
      });
      s.resolve(
        SendTestEvent,
        TestEventSectionMessage.SucceededSendTestEvent({
          event: "custom",
          received: testEvent(verdict(passed())),
        }),
      );
    }),
  );

  it.effect(
    "builds what reaches the API from the choice alone: the fixture for an event, the body as typed with JSON's header for a custom one",
    () =>
      Effect.gen(function* () {
        const event = yield* buildPayload({
          source: "polar",
          provider: "polar",
          payload: { _tag: "Event", event: "subscription.canceled" },
        });
        expect(JSON.parse(event.body)).toMatchObject({
          type: "subscription.canceled",
        });
        expect(event.body).not.toContain("ui_1");
        const custom = yield* buildPayload({
          source: "polar",
          provider: "polar",
          payload: {
            _tag: "Custom",
            body: Redacted.make('{"type":"subscription.active","id":"ui_1"}'),
          },
        });
        expect(custom).toEqual({
          headers: { "content-type": "application/json" },
          body: '{"type":"subscription.active","id":"ui_1"}',
        });
        const sample = yield* buildPayload({
          source: "linear",
          provider: null,
          payload: { _tag: "Event", event: "sample" },
        });
        expect(JSON.parse(sample.body)).toMatchObject({
          type: "durablehooks.test",
          source: "linear",
        });
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

  it.effect(
    "one that failed in report mode, and was delivered, is never to be checked again",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.fire(form, "submit", {
          entries: [["event", "invoice.paid"]],
        }).expectExact(SendTestEvent);
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "invoice.paid",
            received: testEvent(verdict(failures.NoSecret, "report")),
          }),
        );
        // Why, with what to do behind its ⓘ (`Verdict.reasonTip`), which
        // never says to check it again.
        s.expect(Locator.attr("data-slot", "reason")).toHaveText(
          "No signing secret was configured for this check.",
        );
        s.expect(Locator.text("check this request again")).toBeAbsent();
      }),
  );

  it.effect("sends one with a fault, and says the failure was asked for", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(TestEventSectionNoDeps, props);
      story
        .send(TestEventSectionMessage.ChoseFault({ fault: "stale" }))
        .expectNone();
      story
        .send(
          TestEventSectionMessage.SubmittedTestEvent({
            payload: { _tag: "Event", event: "invoice.paid" },
            fault: "stale",
          }),
        )
        .expectExact(SendTestEvent);
      expect(story.pending[0]?.command.args).toMatchObject({ fault: "stale" });
      story.resolve(
        SendTestEvent,
        TestEventSectionMessage.SucceededSendTestEvent({
          event: "invoice.paid",
          received: testEvent(verdict(failures.TimestampOutside), "stale"),
        }),
      );
      expect(story.model.sent?.received.held).toBe(true);
      story.send(TestEventSectionMessage.ChoseFault({ fault: "" }));
      expect(story.model.sent).toBeNull();

      const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
      s.click(HtmlLocator.role("radio", { name: "Stale" })).expectNone();
      s.fire(form, "submit", {
        entries: [["event", "invoice.paid"]],
      }).expectExact(SendTestEvent);
      s.resolve(
        SendTestEvent,
        TestEventSectionMessage.SucceededSendTestEvent({
          event: "invoice.paid",
          received: testEvent(verdict(failures.TimestampOutside), "stale"),
        }),
      );
      // The mark says it failed, as asked: what was asked for needs no
      // word more, and no advice.
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "test-result"),
          Locator.attr("data-verdict", "held"),
        ),
      ).toExist();
      s.expect(Locator.text("Sent with the fault")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "reason")).toBeAbsent();
    }),
  );
});

describe("checking a source's held requests again", () => {
  const recipients = [
    { name: "app", listen: true },
    { name: "billing", listen: false },
  ];
  const props = {
    environmentId,
    source: "stripe",
    sender: "Stripe",
    routingVersion: 7,
    held: "150",
    tests: true,
    offered: true,
    recipients,
    framed: false,
    pushed: false,
  };
  const scope = (count: number, newest: number | null, more = false) => ({
    count,
    more,
    newest: newest === null ? null : requestId(newest),
  });
  // What the server is held to: no newer than the newest reviewed, the
  // sender's only, and exactly the destinations named.
  const confirmed = {
    routingVersion: 7,
    through: requestId(9),
    origin: "sender",
    expect: [
      { destination: "app", via: "listen" },
      { destination: "billing", via: "dispatch" },
    ],
  } as const;

  it.effect(
    "the button opens a review read afresh, and sends nothing until it is confirmed",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          nonce: 1,
        });
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(2, 9),
            tests: scope(3, 12),
          }),
        );
        story.expectNone();
        expect(story.model.review).toMatchObject({
          _tag: "Ready",
          includeTests: false,
          recipients,
        });
        // Cancel, or Escape, closes it with nothing sent.
        story.send(CheckHeldSectionMessage.CancelledReview());
        story.expectNone();
        expect(story.model.review).toBeNull();
        expect(story.model.tally).toBeNull();
      }),
  );

  it.effect(
    "the review says the count, the test events left out, and every destination by name",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CheckHeldSectionNoDeps, props);
        s.click(
          HtmlLocator.role("button", { name: "Check 150 again" }),
        ).expectExact(ReviewHeld);
        s.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(2, 9),
            tests: scope(3, 12),
          }),
        );
        const review = Locator.attr("data-slot", "check-held-review");
        s.expect(
          Locator.inside(review, Locator.text("Check 2 held webhooks again?")),
        ).toExist();
        s.expect(Locator.attr("data-slot", "check-held-effect")).toHaveText(
          "Each that passes queues deliveries to the handlers below. Those that fail stay held.",
        );
        s.expect(Locator.attr("data-slot", "check-held-recipients")).toHaveText(
          "app via dh listen, billing",
        );
        s.expect(Locator.attr("data-slot", "include-tests")).toExist();
        s.expect(Locator.text("Include 3")).toExist();
        // Nothing is sent until the verb that repeats it is pressed.
        s.expectNone();
        s.click(Locator.attr("data-slot", "confirm-check-held")).expectExact(
          CheckHeldBatch,
        );
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          scope: confirmed,
          pushed: false,
        });
        s.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [],
            next: null,
          }),
        );
      }),
  );

  it.effect(
    "test events go only when ticked in, and widen the bound to the newest of either",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(2, 9),
            tests: scope(3, 12),
          }),
        );
        story.send(
          CheckHeldSectionMessage.ToggledIncludeTests({ include: true }),
        );
        story
          .send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 1 }))
          .expectExact(CheckHeldBatch);
        expect(story.pending[0]?.command.args).toMatchObject({
          scope: { ...confirmed, through: requestId(12), origin: null },
        });
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [],
            next: null,
          }),
        );
      }),
  );

  it.effect(
    "only test events held: nothing is confirmed until they are ticked in",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CheckHeldSectionNoDeps, {
          ...props,
          held: "0",
        });
        s.click(
          HtmlLocator.role("button", { name: "Check test events again" }),
        ).expectExact(ReviewHeld);
        s.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(0, null),
            tests: scope(2, 4),
          }),
        );
        s.expect(
          Locator.text("Include test events to check them again"),
        ).toExist();
        s.expect(
          Locator.text(
            "None from Stripe is held. Include the test events to check them.",
          ),
        ).toExist();
        s.expect(
          Locator.attr("data-slot", "confirm-check-held"),
        ).toHaveAttribute("disabled", "");
        s.expectNone();
      }),
  );

  it.effect(
    "fails closed: destinations unread, an answer to an earlier review, a second press",
    () =>
      Effect.gen(function* () {
        // Routing unread: the review says so, and offers no confirmation.
        const unread = yield* Story.make(CheckHeldSectionNoDeps, {
          ...props,
          recipients: null,
        });
        unread
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        unread.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(2, 9),
            tests: scope(0, null),
          }),
        );
        expect(unread.model.review?._tag).toBe("Unreadable");
        unread.send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 1 }));
        unread.expectNone();

        // Reviewed twice: what the first read answers is not the review.
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        // An answer for another review than the one open changes nothing.
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 7,
            sender: scope(40, 90),
            tests: scope(0, null),
          }),
        );
        expect(story.model.review?._tag).toBe("Reading");
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 2,
            sender: scope(2, 9),
            tests: scope(0, null),
          }),
        );
        story.send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 1 }));
        story.expectNone();
        // Confirmed once, a second press sends nothing more.
        story
          .send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 2 }))
          .expectExact(CheckHeldBatch)
          .keepPending(CheckHeldBatch);
        story.send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 2 }));
        story.send(CheckHeldSectionMessage.ClickedCheckHeld());
        // Still the one batch, and no review opened while it runs.
        expect(story.pending).toHaveLength(1);
        expect(story.model.review).toBeNull();
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [],
            next: null,
          }),
        );
      }),
  );

  test("a review whose destinations changed since it was read confirms nothing", () => {
    const ready = {
      _tag: "Ready" as const,
      sender: scope(2, 9),
      tests: scope(0, null),
      recipients,
      routingVersion: 7,
      includeTests: false,
    };
    expect(scopeOf(ready, recipients, 7)).toEqual({
      _tag: "Confirmable",
      scope: confirmed,
    });
    expect(scopeOf(ready, recipients, 8)).toEqual({ _tag: "Changed" });
    // A handler added: not what was confirmed.
    expect(
      scopeOf(ready, [...recipients, { name: "audit", listen: false }], 7),
    ).toEqual({ _tag: "Changed" });
    // The machine's destination now goes to its own URL.
    expect(
      scopeOf(
        ready,
        [
          { name: "app", listen: false },
          { name: "billing", listen: false },
        ],
        7,
      ),
    ).toEqual({ _tag: "Changed" });
    expect(scopeOf(ready, null, null)).toEqual({ _tag: "Unknown" });
    expect(
      scopeOf({ ...ready, sender: scope(0, null) }, recipients, 7),
    ).toEqual({
      _tag: "Empty",
    });
  });

  it.effect(
    "goes batch after batch within the scope, and the tally says what was queued, kept once none is held",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CheckHeldSectionNoDeps, props);
        s.click(
          HtmlLocator.role("button", { name: "Check 150 again" }),
        ).expectExact(ReviewHeld);
        s.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(100, 9, true),
            tests: scope(0, null),
          }),
        );
        s.expect(Locator.text("Check 100+ held webhooks again?")).toExist();
        s.click(Locator.attr("data-slot", "confirm-check-held")).expectExact(
          CheckHeldBatch,
        );
        s.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [
              checkedAgain("verified", verdict(passed()), 2),
              checkedAgain("held", verdict(failures.TimestampOutside)),
            ],
            next: requestId(5),
          }),
        ).expectExact(CheckHeldBatch);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          before: requestId(5),
          scope: confirmed,
          pushed: false,
        });
        s.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [
              new RequestCheck({
                ...checkedAgain("held", verdict(failures.NoMatch)),
                test: true,
              }),
            ],
            next: null,
          }),
        );
        s.expectNone();
        // Queued, never "delivered": what the app answered comes after.
        s.expect(Locator.attr("data-slot", "checked-held")).toHaveText(
          /^Checked 3 again: 1 verified and queued, 1 still held, 1 test event still held\.Still held: Signed 10 minutes before it arrived.*2 deliveries queued\. Responses show on each request\./,
        );
        s.expect(
          Locator.attr("data-slot", "checked-held-requests"),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?source=stripe`,
        );
      }),
  );

  it.effect(
    "a run routing refuses stops, keeps what was done, and says to review again",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 1,
            sender: scope(2, 9),
            tests: scope(0, null),
          }),
        );
        story
          .send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 1 }))
          .expectExact(CheckHeldBatch);
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [],
            next: requestId(5),
          }),
        );
        // A batch that moved nowhere stops the run.
        story.expectNone();
        expect(story.model.running).toBe(false);

        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(ReviewHeld);
        story.resolve(
          ReviewHeld,
          CheckHeldSectionMessage.ReadHeldReview({
            nonce: 2,
            sender: scope(2, 9),
            tests: scope(0, null),
          }),
        );
        story
          .send(CheckHeldSectionMessage.ConfirmedCheckHeld({ nonce: 2 }))
          .expectExact(CheckHeldBatch);
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.FailedCheckHeldBatch({
            message:
              "Where these webhooks go changed after you reviewed them. Nothing more was sent. Review them again.",
          }),
        );
        story.expectNone();
        expect(story.model).toMatchObject({
          running: false,
          error:
            "Where these webhooks go changed after you reviewed them. Nothing more was sent. Review them again.",
        });
      }),
  );
});

describe("Connections: where webhooks go, then sources and destinations", () => {
  const open = (local = false) =>
    HtmlScene.make(ConnectionsPageNoDeps, {
      route: AppRoute.Connections({ params }),
      now,
      ingest,
      local,
      freshness: "polling",
      via: null,
    }).pipe(
      Effect.tap((scene) => Effect.sync(() => scene.loaded("providers", []))),
    );

  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const answered = (status: number, iso = "2026-11-27T11:58:00Z") => ({
    at: at(iso),
    durationMillis: 12,
    outcome: "Responded" as const,
    status,
  });

  /** billing answers every attempt 503; audit takes everything. */
  const billingDown = activity({
    destinations: [
      {
        destination: "billing",
        delivered: 0,
        failed: 0,
        retried: 12,
        retrying: 12,
        nextAttemptAt: at("2026-11-27T12:02:00Z"),
        lastAttempt: answered(503),
      },
      {
        destination: "audit",
        delivered: 18,
        failed: 0,
        retried: 0,
        lastAttempt: answered(200, "2026-11-27T11:59:00Z"),
      },
    ],
  });

  /** Every destination takes everything. */
  const allHealthy = activity({
    destinations: [
      {
        destination: "billing",
        delivered: 30,
        failed: 0,
        retried: 0,
        lastAttempt: answered(200),
      },
      {
        destination: "audit",
        delivered: 18,
        failed: 0,
        retried: 0,
        lastAttempt: answered(204),
      },
    ],
  });

  /** stripe verifies with its secret, github reports, both verified today. */
  const verifying = sources(
    source("github", {
      verify: "github",
      mode: "report",
      secret: sourceSecret("7c1e"),
      counts: { received: 6, verified: 6 },
    }),
    source("stripe", {
      verify: "stripe",
      secret: sourceSecret("a2ed"),
      destinations: ["billing", "audit"],
      counts: { received: 12, verified: 12 },
    }),
  );

  it.effect(
    "says in one line how many more sources webhooks came from than are listed",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded(
            "sources",
            new SourcesOverview({
              ...sources(source("stripe", { verify: "stripe" })),
              unlisted: 1,
            }),
          )
          .loaded("secrets", [])
          .loaded("activity", activity({ destinations: [] }));
        s.expect(Locator.attr("data-slot", "unlisted-sources")).toHaveText(
          "+1 quieter source in the last day",
        );
      }),
  );

  it.effect(
    "leads with where webhooks go: each source and what it sent, a line to each destination, and the routes in words",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded("sources", verifying)
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        const headings = ["Where webhooks go", "Sources", "Destinations"];
        for (const name of headings) {
          s.expect(HtmlLocator.role("heading", { name })).toExist();
        }
        s.expect(
          HtmlLocator.role("heading", { name: "Connections" }),
        ).toHaveCount(1);
        // What it sent; how it stands is its row's in the table, with
        // what puts it right.
        s.expect(Locator.attr("data-route", "stripe")).toHaveText(
          /^stripe\s*12 received(To billing, audit)?$/,
        );
        s.expect(Locator.attr("data-source", "github")).toHaveText(
          /Report only/,
        );
        for (const line of [
          "stripe billing",
          "stripe audit",
          "github billing",
        ]) {
          s.expect(Locator.attr("data-line", line)).toExist();
        }
        s.expect(Locator.attr("data-line")).toHaveCount(3);
        // Where a destination is, is its row's; the map says how it is.
        s.expect(
          Locator.inside(
            Locator.attr("data-to", "audit"),
            Locator.text("audit.acme.test/in", { exact: false }),
          ),
        ).toBeAbsent();
        s.expect(Locator.attr("data-destination", "audit")).toHaveText(
          /audit\.acme\.test\/in/,
        );
        s.expect(Locator.attr("data-slot", "routes")).toHaveText(
          "github goes to billing; stripe goes to billing and audit.",
        );
        s.expect(Locator.text("Incoming")).toBeAbsent();
        s.expect(Locator.text("Outgoing")).toBeAbsent();
      }),
  );

  it.effect(
    "a failing destination: marked on the map with its last answer, its routes red and dashed, first and marked in the table",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded("sources", verifying)
          .loaded("secrets", [])
          .loaded("activity", billingDown);
        s.expect(Locator.attr("data-to", "billing")).toHaveText(
          /billing\s*Failing.*0 of 12 delivered · last answer 503/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-to", "billing"),
            Locator.attr("data-health", "Failing"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-to", "audit")).toHaveText(
          /Healthy.*18 of 18 delivered · last answer 200/,
        );
        // A colour and a pattern: never a colour alone.
        for (const line of ["stripe billing", "github billing"]) {
          s.expect(Locator.attr("data-line", line)).toHaveAttribute(
            "data-tone",
            "destructive",
          );
          s.expect(Locator.attr("data-line", line)).toHaveAttribute(
            "stroke-dasharray",
            "6 4",
          );
        }
        s.expect(Locator.attr("data-line", "stripe audit")).toHaveAttribute(
          "data-tone",
          "default",
        );
        // The table: the failing one first, marked; what it answered is
        // the map's, said once.
        const rows = s.all(Locator.attr("data-destination"));
        expect(rows.map((row) => row.attrs?.["data-destination"])).toEqual([
          "billing",
          "audit",
        ]);
        s.expect(Locator.attr("data-destination", "billing")).toHaveAttribute(
          "data-marked",
          "",
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-destination", "billing"),
            Locator.attr("data-health"),
          ),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "every destination healthy and every source verified: nothing marked, no line red",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded("sources", verifying)
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        s.expect(Locator.attr("data-marked")).toHaveCount(0);
        s.expect(Locator.attr("data-tone", "destructive")).toHaveCount(0);
        s.expect(Locator.attr("data-health", "Healthy")).toHaveCount(2);
        s.expect(Locator.attr("data-unrouted")).toHaveCount(0);
        s.expect(Locator.text("Add to config")).toBeAbsent();
        s.expect(Locator.attr("data-source", "stripe")).toHaveText(/Enforced/);
        s.expect(Locator.attr("data-source", "github")).toHaveText(
          /Report only/,
        );
        s.expect(Locator.text("Verified")).toBeAbsent();
      }),
  );

  it.effect(
    "a source routing does not name: faint on the map, and in the table with Connect",
    () =>
      Effect.gen(function* () {
        const s = yield* open(true);
        s.loaded("routing", routing())
          .loaded(
            "sources",
            sources(
              source("stripe", { verify: "stripe", secret: sourceSecret() }),
              source("shopify", {
                inRouting: false,
                destinations: [],
                counts: { received: 1 },
              }),
            ),
          )
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        // Faint and with no line: how it stands is said once, by its row.
        s.expect(Locator.attr("data-unrouted", "shopify")).toHaveText(
          /^shopify\s*1 received$/,
        );
        // What puts it right is its row's, not the map's too.
        s.expect(
          Locator.inside(
            Locator.attr("data-unrouted", "shopify"),
            HtmlLocator.role("button"),
          ),
        ).toBeAbsent();
        // Not a route: no line from it.
        s.expect(Locator.attr("data-line")).toHaveCount(3);
        s.expect(Locator.attr("data-source", "shopify")).toHaveText(
          /Not connected/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "shopify"),
            HtmlLocator.role("button", { name: "Connect shopify" }),
          ),
        ).toExist();
        s.expect(Locator.text("Add to config")).toBeAbsent();
      }),
  );

  it.effect(
    "says a source's secret is the provider's, and what having none means in its mode",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded(
            "sources",
            sources(
              source("github", { verify: "github", mode: "report" }),
              source("shopify", { verify: "shopify" }),
              source("stripe", {
                verify: "stripe",
                secret: sourceSecret("a2ed"),
              }),
            ),
          )
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        s.expect(Locator.attr("data-source", "stripe")).toHaveText(
          /Stripe signing secret ending a2ed/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "github"),
            Locator.text("Every webhook fails, delivered anyway"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "shopify"),
            Locator.text("Every webhook held"),
          ),
        ).toExist();
      }),
  );

  it.effect(
    "names a destination nothing is sent to under the map, and a machine's destination as one",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "routing",
          routing({
            destinations: {
              billing: { url: "https://api.acme.test/hooks" },
              laptop: { url: "http://localhost:3000/hooks", via: "listen" },
              audit: { url: "https://audit.acme.test/in" },
            },
            connections: [
              { source: "stripe", destination: "billing" },
              { source: "stripe", destination: "laptop" },
            ],
          }),
        )
          .loaded("sources", sources())
          .loaded("secrets", [])
          .loaded("activity", activity({ destinations: [] }));
        s.expect(Locator.attr("data-slot", "unconnected")).toHaveText(
          "Nothing is sent to audit: no source is connected to it.",
        );
        s.expect(Locator.attr("data-to", "audit")).toHaveText(
          /Not connected.*Nothing sent to it yet/,
        );
        // Which sources go there is the map's lines; how it is reached,
        // when not as usual, its row's.
        s.expect(Locator.attr("data-destination", "laptop")).toHaveText(
          /laptop\s*http:\/\/localhost:3000\/hooks · via dh listen/,
        );
        s.expect(Locator.text("from stripe", { exact: false })).toBeAbsent();
        s.expect(Locator.text("from no source", { exact: false })).toBeAbsent();
      }),
  );

  it.effect(
    "a table of sources, each leading to its own screen, with its standing and what puts it right",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "routing",
          routing({
            destinations: {
              billing: { url: "https://api.acme.test/hooks" },
              audit: { url: "https://audit.acme.test/in" },
            },
            connections: [
              { source: "stripe", destination: "billing" },
              { source: "stripe", destination: "audit" },
              { source: "github", destination: "billing" },
              { source: "shopify", destination: "audit" },
            ],
          }),
        )
          .loaded(
            "sources",
            sources(
              source("github"),
              source("shopify", { verify: "shopify" }),
              source("stripe", {
                verify: "stripe",
                secret: sourceSecret(),
                destinations: ["billing", "audit"],
                counts: { received: 9, verified: 7, failed: 2, held: 2 },
                heldNow: { count: 2, more: false },
              }),
            ),
          )
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        const stripe = Locator.attr("data-source", "stripe");
        s.expect(
          Locator.inside(stripe, HtmlLocator.role("link", { name: "stripe" })),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/stripe`);
        // How many it holds is its standing, once; the day's counts are
        // the map's.
        s.expect(stripe).toHaveText(/Held 2/);
        s.expect(
          Locator.inside(stripe, Locator.attr("data-slot", "held")),
        ).toBeAbsent();
        s.expect(
          Locator.inside(stripe, Locator.text("7 verified")),
        ).toBeAbsent();
        s.expect(Locator.attr("data-route", "stripe")).toHaveText(/9 received/);
        s.expect(
          Locator.inside(stripe, Locator.text("in.acme.test/in/k3x9/stripe")),
        ).toExist();
        s.expect(
          Locator.inside(stripe, HtmlLocator.role("link", { name: "Open" })),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/stripe`);
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "github"),
            HtmlLocator.role("link", { name: "Set up verification" }),
          ),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/github`);
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "shopify"),
            HtmlLocator.role("link", { name: "Set secret" }),
          ),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/sources/shopify#secret`,
        );
      }),
  );

  it.effect(
    "a destination the activity does not list is quiet only when every pending delivery was read",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded("sources", verifying)
          .loaded("secrets", [])
          .loaded("activity", activity({ destinations: [] }));
        const audit = Locator.inside(
          Locator.attr("data-to", "audit"),
          Locator.attr("data-health"),
        );
        s.expect(audit).toHaveAttribute("data-health", "Idle");

        const capped = yield* open();
        capped
          .loaded("routing", routing())
          .loaded("sources", verifying)
          .loaded("secrets", [])
          .loaded(
            "activity",
            activity({ destinations: [], retryingMore: true }),
          );
        capped.expect(audit).toHaveAttribute("data-health", "Unknown");
        capped
          .expect(
            Locator.inside(
              Locator.attr("data-to", "audit"),
              Locator.attr("data-health"),
            ),
          )
          .toHaveText("Unknown");
      }),
  );

  it.effect(
    "whether a source is in routing is read from the routing the map is drawn from, whichever answered first",
    () =>
      Effect.gen(function* () {
        // The overview is older than routing: it does not know github is
        // routed now, and still thinks shopify is.
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded(
            "sources",
            sources(
              source("github", { inRouting: false, destinations: [] }),
              source("shopify"),
            ),
          )
          .loaded("secrets", [])
          .loaded("activity", allHealthy);
        s.expect(
          Locator.inside(
            Locator.attr("data-route", "github"),
            Locator.text("Not connected"),
          ),
        ).toBeAbsent();
        s.expect(Locator.attr("data-unrouted", "github")).toBeAbsent();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "github"),
            Locator.text("Not connected"),
          ),
        ).toBeAbsent();
        s.expect(Locator.attr("data-unrouted", "shopify")).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "shopify"),
            Locator.text("Not connected"),
          ),
        ).toExist();
      }),
  );

  it.effect(
    "what a delivery carries says when the sources are still being read, and when they could not be",
    () =>
      Effect.sync(() => {
        const connected = new Set(["stripe"]);
        const read = AsyncResult.success(
          sources(
            source("stripe", { verify: "stripe", secret: sourceSecret() }),
          ),
        );
        expect(carriesNow(read, connected)).toContain(
          "x-durablehooks-verified: true or false, from stripe.",
        );
        const reading = carriesNow(AsyncResult.initial(true), connected);
        expect(reading.at(-1)).toBe("Reading sources…");
        expect(
          reading.some((line) => line.startsWith("x-durablehooks-verified")),
        ).toBe(false);
        expect(
          carriesNow(
            AsyncResult.fail(
              new Failure({ reason: "unreachable", message: "Try again." }),
            ),
            connected,
          ).at(-1),
        ).toMatch(/^Sources unavailable/);
      }),
  );

  it.effect(
    "what a delivery carries: our signature, and a provider's made fresh for a source that verifies",
    () =>
      Effect.sync(() => {
        const lines = carries([
          source("stripe", { verify: "stripe", secret: sourceSecret() }),
          source("github"),
        ]);
        expect(lines[0]).toMatch(
          /our signature, with the destination's secret\. A sender's own incomplete webhook-\* set goes as sent/,
        );
        expect(lines).toContain(
          "x-durablehooks-verified: true or false, from stripe.",
        );
        expect(
          lines.some((line) =>
            line.startsWith("A fresh Stripe signature from stripe"),
          ),
        ).toBe(true);
      }),
  );
});

describe("a destination's signing secret", () => {
  const props = {
    environmentId,
    destination: "app",
    summary: new SecretSummary({
      kind: "destination",
      name: "app",
      lastFour: "Szc=",
      setAt: DateTime.makeUnsafe("2026-11-27T11:00:00Z"),
      setBy: "durablehooks",
      previous: [],
    }),
    now,
    lookup: "read" as const,
    pushed: false,
  };

  it.effect(
    "a list of secrets that could not be read is never said as one not made",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(DestinationSecretNoDeps, {
          ...props,
          summary: null,
          lookup: "failed",
          pushed: false,
        });
        s.expect(Locator.text("Not generated yet")).toBeAbsent();
        s.expect(Locator.text("Unavailable")).toExist();
        s.expect(
          HtmlLocator.role("button", { name: "Reveal app's signing secret" }),
        ).toExist();
      }),
  );

  it.effect(
    "reveals it on demand, as a new key is shown, until the person is done",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(DestinationSecretNoDeps, props);
        // Ours, said apart from a source's, which is its provider's.
        s.expect(
          HtmlLocator.role("group", {
            name: "app's Durablehooks signing secret",
          }),
        ).toExist();
        s.expect(Locator.text("Szc=")).toExist();
        s.click(
          HtmlLocator.role("button", { name: "Reveal app's signing secret" }),
        ).expectExact(RevealDestinationSecret);
        s.resolve(
          RevealDestinationSecret,
          DestinationSecretMessage.SucceededRevealSecret({
            secret: Redacted.make("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"),
          }),
        );
        s.expect(Locator.attr("data-slot", "secret")).toHaveText(
          "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        );
        s.click(HtmlLocator.role("button", { name: "Done" }));
        s.expect(Locator.attr("data-slot", "secret")).toBeAbsent();

        const story = yield* Story.make(DestinationSecretNoDeps, props);
        story
          .send(DestinationSecretMessage.ClickedReveal())
          .expectExact(RevealDestinationSecret);
        story.resolve(
          RevealDestinationSecret,
          DestinationSecretMessage.SucceededRevealSecret({
            secret: Redacted.make("whsec_x"),
          }),
        );
        // Redacted in the Model, so the devtools never show it in clear.
        expect(Redacted.isRedacted(story.model.shown?.secret)).toBe(true);
      }),
  );

  it.effect(
    "a roll while the page is Live reads nothing itself: its row is pushed, and read in turn",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(DestinationSecretNoDeps, {
          ...props,
          pushed: true,
        });
        story
          .send(DestinationSecretMessage.ClickedRoll())
          .send(DestinationSecretMessage.SubmittedRoll({ keepSeconds: 0 }))
          .expectExact(RollDestinationSecret);
        expect(
          Query.invalidatesEntry(story.pending[0]!.command, ListSecrets, {
            environmentId,
          }),
        ).toBe(false);
        story.resolve(
          RollDestinationSecret,
          DestinationSecretMessage.FailedRollSecret({ message: "No." }),
        );
      }),
  );

  it.effect(
    "rolls it only once asked, and shows the new one with how long the old one lasts",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(DestinationSecretNoDeps, props);
        story.send(DestinationSecretMessage.ClickedRoll());
        story.expectNone();
        expect(story.model.rolling).toBe(true);
        story.send(DestinationSecretMessage.CancelledRoll());
        expect(story.model.rolling).toBe(false);
        story
          .send(DestinationSecretMessage.ClickedRoll())
          .send(DestinationSecretMessage.SubmittedRoll({ keepSeconds: 86_400 }))
          .expectExact(RollDestinationSecret);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          destination: "app",
          keepPreviousSeconds: 86_400,
          pushed: false,
        });
        // While the page polls, the roll reads the secrets again itself.
        expect(
          Query.invalidatesEntry(story.pending[0]!.command, ListSecrets, {
            environmentId,
          }),
        ).toBe(true);
        const until = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
        story.resolve(
          RollDestinationSecret,
          DestinationSecretMessage.SucceededRollSecret({
            secret: Redacted.make("whsec_new"),
            keptUntil: until,
          }),
        );
        expect(story.model.shown?.rolled).toBe(true);

        const s = yield* HtmlScene.make(DestinationSecretNoDeps, props);
        s.click(
          HtmlLocator.role("button", { name: "Roll app's signing secret" }),
        );
        s.expect(Locator.text("Roll app's signing secret?")).toExist();
        s.fire(Locator.attr("data-slot", "roll-form"), "submit", {
          entries: [["keep", "3600"]],
        }).expectExact(RollDestinationSecret);
        expect(s.pending[0]?.command.args).toMatchObject({
          keepPreviousSeconds: 3_600,
        });
        s.resolve(
          RollDestinationSecret,
          DestinationSecretMessage.SucceededRollSecret({
            secret: Redacted.make("whsec_new"),
            keptUntil: until,
          }),
        );
        s.expect(Locator.attr("data-slot", "signing-secret")).toHaveText(
          /Secret rolled · old one accepted until 28 Nov, 12:00:00 UTC/,
        );
      }),
  );
});

describe("verify in your code", () => {
  it.effect(
    "shows a snippet per language, naming the variable and never the secret",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(VerifyInCode, {
          carries: ["x-durablehooks-test: true on a test event's deliveries."],
        });
        // Folded until asked for: the step after revealing a secret.
        s.expect(
          Locator.inside(
            Locator.tag("details"),
            Locator.attr("data-slot", "snippet"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "verify-in-code")).toHaveAttribute(
          "open",
          false,
        );
        s.expect(Locator.text("Show code")).toExist();
        s.expect(Locator.attr("data-slot", "snippet")).toHaveText(
          /new Webhook\(process\.env\.DURABLEHOOKS_SIGNING_SECRET\)/,
        );
        s.expect(Locator.text("npm install standardwebhooks")).toExist();
        // The one mistake everyone makes, said beside the code; the rest
        // is the docs page's.
        s.expect(
          Locator.text("Check the raw body, exactly as it arrived."),
        ).toExist();
        s.expect(Locator.text("Check each delivery with")).toBeAbsent();
        s.click(HtmlLocator.role("button", { name: "Python" }));
        s.expect(Locator.attr("data-slot", "snippet")).toHaveText(
          /Webhook\(os\.environ\["DURABLEHOOKS_SIGNING_SECRET"\]\)/,
        );
        s.expect(Locator.attr("data-slot", "carries")).toHaveText(
          "x-durablehooks-test: true on a test event's deliveries.",
        );
        s.expect(HtmlLocator.role("link", { name: "Docs" })).toHaveAttribute(
          "href",
          "/docs/signed-deliveries",
        );
        const story = yield* Story.make(VerifyInCode, { carries: [] });
        story.send(VerifyInCodeMessage.ClickedLanguage({ language: "go" }));
        expect(story.model.language).toBe("go");
      }),
  );
});

describe("the Overview, where sources verify", () => {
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
            .loaded("issues", noIssues)
            .loaded("routing", AppliedRouting.none)
            .loaded("newest", receivedBefore)
            .loaded("alerts", noAlerts),
        ),
      ),
    );

  it.effect(
    "a figure for held webhooks, and a banner for a source with no secret",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              heldNow: { count: 3, more: false },
            }),
            source("github", { verify: "github" }),
          ),
        ).loaded("activity", activity({ held: 5 }));
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "stat"),
            Locator.text("Held"),
          ),
        ).toExist();
        s.expect(Locator.text("3 still held", { exact: true })).toExist();
        s.expect(Locator.attr("data-slot", "source-alert")).toHaveText(
          /github has no secretEvery webhook is held/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "source-alert"),
            HtmlLocator.role("link", { name: "Set secret" }),
          ),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/github`);
        // The Sources table says it too, beside github.
        s.expect(Locator.attr("data-source", "github")).toHaveText(
          /No secret · Set secret/,
        );
      }),
  );

  it.effect(
    "the held backlog is said whatever the window held, and none held never claims nothing failed",
    () =>
      Effect.gen(function* () {
        // Held two hours ago, still held, and the window shows the last hour.
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", {
              verify: "stripe",
              secret: sourceSecret(),
              heldNow: { count: 1, more: false },
            }),
          ),
        ).loaded("activity", activity({ held: 0 }));
        s.expect(Locator.text("1 still held", { exact: true })).toExist();
        s.expect(Locator.text("Nothing failed verification")).toBeAbsent();
        // Verification since turned off: the backlog still shows.
        const off = yield* open();
        off
          .loaded(
            "sources",
            sources(source("stripe", { heldNow: { count: 2, more: false } })),
          )
          .loaded("activity", activity({ held: 0 }));
        off.expect(Locator.text("2 still held", { exact: true })).toExist();
        // None held, now or in the window: the 0 alone, never a pass.
        const none = yield* open();
        none
          .loaded(
            "sources",
            sources(
              source("stripe", { verify: "stripe", secret: sourceSecret() }),
            ),
          )
          .loaded("activity", activity({ held: 0 }));
        none.expect(Locator.text("still held", { exact: false })).toBeAbsent();
        none.expect(Locator.text("Nothing failed verification")).toBeAbsent();
      }),
  );

  it.effect(
    "a source whose webhooks were all held reads Held, not Not routed",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "sources",
          sources(
            source("stripe", { verify: "stripe", secret: sourceSecret() }),
          ),
        ).loaded(
          "activity",
          activity({
            held: 4,
            sources: [
              {
                source: "stripe",
                received: 4,
                held: 4,
                delivered: 0,
                failed: 0,
                retried: 0,
              },
            ],
          }),
        );
        s.expect(Locator.text("Not routed")).toBeAbsent();
        s.expect(Locator.text("4 held")).toExist();
      }),
  );

  it.effect("no figure for held webhooks where nothing verifies", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("sources", sources(source("stripe"))).loaded(
        "activity",
        activity(),
      );
      s.expect(Locator.text("Held")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "source-alert")).toBeAbsent();
    }),
  );
});
