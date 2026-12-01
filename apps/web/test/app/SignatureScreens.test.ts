/**
 * The screens of verification (docs/signatures.md, "The dashboard"): the
 * Requests list's marks and filter, a request's Verification card and
 * Check again, a source's screen and its sections (its secret, test
 * events, checking held requests again), Connections (where webhooks go,
 * sources and destinations, and their two kinds of secret) and
 * a destination's signing secret, and the Overview's figure and banners.
 */
import { SourcesOverview } from "@durablehooks/api/Sources";
import { describe, expect } from "bun:test";
import { RequestListEntry } from "@durablehooks/api/Verdicts";
import { it } from "@durablehooks/testing/it";
import {
  PreviousSecret,
  SecretSummary,
} from "@durablehooks/signatures/domain/SecretSummary";
import { Component, Query, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story, TestHost } from "@effect/ui/testing";
import { DateTime, Effect, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Format from "#lib/format";
import { Filter, FilterEvents } from "#ui/filter";
import {
  DestinationSecretMessage,
  DestinationSecretNoDeps,
  RevealDestinationSecret,
  RollDestinationSecret,
} from "../../src/app/pages/connections/DestinationSecret.ts";
import { ConnectionsPageNoDeps } from "../../src/app/pages/connections/ConnectionsPage.ts";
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
  ReplayRequest,
} from "../../src/app/pages/requests/RequestPage.ts";
import {
  RequestsPageMessage,
  RequestsPageNoDeps,
} from "../../src/app/pages/requests/RequestsPage.ts";
import {
  CheckHeldBatch,
  CheckHeldSectionMessage,
  CheckHeldSectionNoDeps,
} from "../../src/app/pages/sources/CheckHeldSection.ts";
import {
  doneText,
  RemoveSourceSecret,
  SecretSectionMessage,
  SecretSectionNoDeps,
  SetSourceSecret,
} from "../../src/app/pages/sources/SecretSection.ts";
import { SourcePageNoDeps } from "../../src/app/pages/sources/SourcePage.ts";
import {
  SendTestEvent,
  TestEventSectionMessage,
  TestEventSectionNoDeps,
} from "../../src/app/pages/sources/TestEventSection.ts";
import {
  GetRequest,
  GetRequestDeliveries,
} from "../../src/app/queries/GetRequest.ts";
import { GetRouting } from "../../src/app/queries/GetRouting.ts";
import { ListSecrets } from "../../src/app/queries/ListSecrets.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  activity,
  environmentId,
  now,
  request,
  requestId,
  routing,
  source,
  sourceSecret,
  sources,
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
      local: false,
      freshness: "live",
    });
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
    "marks each row with its verdict and a test event as one, and a held one's deliveries as not delivered",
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
        s.expect(Locator.attr("data-verdict", "verified")).toHaveCount(2);
        s.expect(Locator.attr("data-verdict", "held")).toHaveText(/Held/);
        s.expect(Locator.attr("data-verdict", "delivered")).toHaveText(
          /Failed, delivered/,
        );
        s.expect(Locator.attr("data-slot", "test-event")).toHaveCount(1);
        s.expect(Locator.text("Not delivered")).toHaveCount(1);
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
        local: false,
        freshness: "live",
      });
      story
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
  const props = {
    route: AppRoute.Request({ params: { ...params, requestId: requestId(1) } }),
    now,
    ingest,
    local: true,
    freshness: "polling" as const,
    layout: "page" as const,
  };
  const open = () => HtmlScene.make(RequestPageNoDeps, props);
  const card = Locator.attr("data-slot", "verification");

  it.effect("a request not checked has no card", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(null)).loaded("deliveries", []);
      s.expect(card).toBeAbsent();
      s.expect(
        HtmlLocator.role("button", { name: "Replay this request" }),
      ).toExist();
    }),
  );

  it.effect("verified: the sentence, and every step passed", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(verdict(passed()))).loaded(
        "deliveries",
        [],
      );
      s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
        "Verified as Stripe, with the secret ending 9f2c.",
      );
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
          "deliveries",
          [],
        );
        s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
          /the previous secret ending 1a2b, still accepted while the secret is rolled/,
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
    it.effect(
      `held for ${tag}: why, what to do, Check again, and no Replay`,
      () =>
        Effect.gen(function* () {
          const s = yield* open();
          s.loaded("request", checkedRequest(verdict(failures[tag]))).loaded(
            "deliveries",
            [],
          );
          s.expect(Locator.attr("data-reason", tag)).toHaveText(/What to do:/);
          s.expect(Locator.attr("data-slot", "verdict")).toHaveText(
            "Held: it failed verification as Stripe, so it was not delivered.",
          );
          s.expect(
            Locator.inside(card, Locator.attr("data-passed", "false")),
          ).toHaveCount(1);
          s.expect(Locator.attr("data-slot", "held")).toHaveText(
            /Held: not delivered, because verification failed/,
          );
          s.expect(
            HtmlLocator.role("button", { name: "Replay this request" }),
          ).toBeAbsent();
          s.expect(
            HtmlLocator.role("button", { name: "Check this request again" }),
          ).toHaveCount(2);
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

  it.effect("the provider's hint names a command, set as code", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
        "deliveries",
        [],
      );
      s.expect(Locator.attr("data-reason", "NoMatch")).toHaveText(
        /`?stripe listen`? signs with a secret of its own/,
      );
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "reason"),
          Locator.tag("code"),
        ),
      ).toExist();
    }),
  );

  it.effect("in report mode: failed, and delivered anyway, with Replay", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "request",
        checkedRequest(verdict(failures.NoMatch, "report")),
      ).loaded("deliveries", []);
      s.expect(Locator.attr("data-slot", "deliveries-note")).toHaveText(
        /Failed verification, delivered anyway/,
      );
      s.expect(
        HtmlLocator.role("button", { name: "Replay this request" }),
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
        "deliveries",
        [],
      );
      s.expect(Locator.attr("data-slot", "test-event")).toExist();
      s.expect(Locator.text("A test event: signed by Durablehooks")).toExist();
    }),
  );

  it.effect("checks again, and says each of the endpoint's outcomes", () =>
    Effect.gen(function* () {
      const outcomes = [
        [
          checkedAgain("verified", verdict(passed()), 1),
          "Verified, and delivered",
        ],
        [checkedAgain("released", null, 1), "Released, and delivered"],
        [checkedAgain("held", verdict(failures.NoMatch)), "Still held"],
        [
          checkedAgain("notHeld", verdict(passed())),
          "Not held, so nothing was done",
        ],
      ] as const;
      for (const [check, title] of outcomes) {
        const s = yield* open();
        s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
          "deliveries",
          [],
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
              GetRequestDeliveries.toLayer(() => Effect.succeed([])),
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
              GetRouting.toLayer(() => Effect.never),
            ]),
          ),
          props,
        );
        yield* TestHost.settle;
        expect(root.text()).toContain("Use the terminal instead");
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
        expect(root.text()).toContain(
          "Still heldIt failed the same way again, and is not delivered.",
        );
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
          "deliveries",
          [],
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
          "deliveries",
          [],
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
          /Released, and delivered/,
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
        ).loaded("deliveries", []);
        s.click(
          Locator.inside(
            card,
            HtmlLocator.role("button", { name: "Check this request again" }),
          ),
        ).expectExact(CheckRequest);
        // Live, the check's row is pushed and the request read again with
        // its new verdict before the check itself answers.
        s.loaded("request", checkedRequest(verdict(failures.NoMatch)));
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
        .loaded("deliveries", []);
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
    "checking again while Live reads nothing itself, and while polling reads the verdict and this request's page",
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
              .loaded("deliveries", []);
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
        expect(Query.invalidatesEntry(live, GetRequestDeliveries, own(1))).toBe(
          false,
        );

        const polling = yield* checkAgain("polling");
        expect(Query.invalidatesEntry(polling, GetRequest, own(1))).toBe(true);
        expect(
          Query.invalidatesEntry(polling, GetRequestDeliveries, own(1)),
        ).toBe(true);
        expect(
          Query.invalidatesEntry(polling, GetRequestDeliveries, own(2)),
        ).toBe(false);
      }),
  );

  it.effect("a replay the API refuses as held is said plainly", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "request",
        checkedRequest(verdict(failures.NoMatch, "report")),
      ).loaded("deliveries", []);
      s.click(
        HtmlLocator.role("button", { name: "Replay this request" }),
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
    });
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
      ).loaded("failures", { items: [], next: null });
      s.expect(HtmlLocator.role("alert")).toHaveText(/could not be reached/);
    }),
  );

  it.effect("a source it does not know", () =>
    Effect.gen(function* () {
      const s = yield* open("nothing");
      s.loaded("sources", sources(source("stripe"))).loaded("failures", {
        items: [],
        next: null,
      });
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
        ).loaded("failures", { items: [], next: null });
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
        ).loaded("failures", failedPage);
        s.expect(Locator.attr("data-slot", "source-alert")).toHaveText(
          "stripe verifies and has no secret: every webhook from it is held.",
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
        s.expect(
          Locator.text("https://in.acme.test/in/k3x9/stripe"),
        ).toHaveCount(3);
        s.expect(
          Locator.text("dh requests verify --failed --source stripe --local"),
        ).toExist();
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
        ).loaded("failures", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "report-mode")).toHaveText(
          /Report mode: what fails is delivered anyway/,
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
        s.loaded("sources", sources(source("stripe"))).loaded("failures", {
          items: [],
          next: null,
        });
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
        ).loaded("failures", { items: [], next: null });
        s.expect(Locator.attr("data-slot", "not-verifying")).toExist();
        s.expect(Locator.attr("data-slot", "source-failures")).toExist();
        s.expect(Locator.text("Held now")).toExist();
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
    local: true,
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

  it.effect("sets it from the form, read on submit as a redacted secret", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretSectionNoDeps, props);
      s.expect(
        Locator.text("No secret: every webhook from it fails verification"),
      ).toExist();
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
        /Set\. stripe now verifies with the secret ending 4e1a\./,
      );
      s.expect(Locator.text("dh secrets set stripe --local")).toExist();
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
      story.resolve(
        SetSourceSecret,
        SecretSectionMessage.SucceededSetSecret({ summary: rolled }),
      );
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
      expect(story.model.done && doneText(story.model.done, "stripe")).toBe(
        `Set. stripe now verifies with the secret ending 4e1a; the one ending 9f2c is accepted until ${Format.moment(DateTime.add(now, { days: 1 }))}.`,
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

  it.effect("removes it only once asked, and confirmed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretSectionNoDeps, {
        ...props,
        secret: sourceSecret(),
        pushed: false,
      });
      s.expect(Locator.text("Remove stripe's secret?")).toBeAbsent();
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectNone();
      s.expect(Locator.text("Remove stripe's secret?")).toExist();
      s.click(
        HtmlLocator.role("button", { name: "Remove secret" }),
      ).expectExact(RemoveSourceSecret);
      s.resolve(
        RemoveSourceSecret,
        SecretSectionMessage.CompletedRemoveSecret({ message: null }),
      );
      s.expect(HtmlLocator.role("status")).toHaveText(
        /Removed stripe's secret\./,
      );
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
      );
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
    local: true,
    pushed: false,
  };

  it.effect(
    "offers the provider's events and the faults its scheme can fail",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.expect(
          HtmlLocator.role("option", { name: /^payment_intent\.succeeded/ }),
        ).toExist();
        s.expect(HtmlLocator.role("radio")).toHaveCount(5);
        s.expect(
          Locator.text("dh trigger stripe payment_intent.succeeded --local"),
        ).toExist();

        const github = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          verify: source("github", { verify: "github" }).verify,
          pushed: false,
        });
        // GitHub signs no time: nothing to make stale.
        github.expect(HtmlLocator.role("radio")).toHaveCount(4);

        const plain = yield* HtmlScene.make(TestEventSectionNoDeps, {
          ...props,
          verify: null,
          pushed: false,
        });
        plain.expect(HtmlLocator.role("radio")).toBeAbsent();
        plain.expect(HtmlLocator.role("combobox")).toBeAbsent();
      }),
  );

  it.effect(
    "sends one with no fault, and shows its verdict as a request's",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.fire(Locator.attr("data-slot", "test-event-form"), "submit", {
          entries: [
            ["event", "invoice.paid"],
            ["fault", ""],
          ],
        }).expectExact(SendTestEvent);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          provider: "stripe",
          event: "invoice.paid",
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
          /Received, verified, with 1 delivery/,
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

  it.effect(
    "one that failed in report mode, and was delivered, is never to be checked again",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
        s.fire(Locator.attr("data-slot", "test-event-form"), "submit", {
          entries: [
            ["event", "invoice.paid"],
            ["fault", ""],
          ],
        }).expectExact(SendTestEvent);
        s.resolve(
          SendTestEvent,
          TestEventSectionMessage.SucceededSendTestEvent({
            event: "invoice.paid",
            received: testEvent(verdict(failures.NoSecret, "report")),
          }),
        );
        s.expect(Locator.attr("data-slot", "reason")).toHaveText(
          /Set the source's secret/,
        );
        s.expect(Locator.text("check this request again")).toBeAbsent();
      }),
  );

  it.effect("sends one with a fault, and says the failure was asked for", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(TestEventSectionNoDeps, props);
      story
        .send(
          TestEventSectionMessage.SubmittedTestEvent({
            event: "invoice.paid",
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

      const s = yield* HtmlScene.make(TestEventSectionNoDeps, props);
      s.fire(Locator.attr("data-slot", "test-event-form"), "submit", {
        entries: [
          ["event", "invoice.paid"],
          ["fault", "stale"],
        ],
      }).expectExact(SendTestEvent);
      s.resolve(
        SendTestEvent,
        TestEventSectionMessage.SucceededSendTestEvent({
          event: "invoice.paid",
          received: testEvent(verdict(failures.TimestampOutside), "stale"),
        }),
      );
      s.expect(Locator.attr("data-slot", "test-result")).toHaveText(
        /Sent with the fault stale, so this is the failure that was asked for\./,
      );
      // What was asked for needs no advice.
      s.expect(Locator.attr("data-slot", "reason")).toBeAbsent();
    }),
  );
});

describe("checking a source's held requests again", () => {
  const props = {
    environmentId,
    source: "stripe",
    held: "150",
    pushed: false,
  };

  it.effect(
    "goes batch after batch, one at a time, and says what all of them did",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(CheckHeldBatch);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          pushed: false,
        });
        story
          .resolve(
            CheckHeldBatch,
            CheckHeldSectionMessage.SucceededCheckHeldBatch({
              checked: [
                checkedAgain("verified", verdict(passed()), 1),
                checkedAgain("held", verdict(failures.TimestampOutside)),
              ],
              next: requestId(5),
            }),
          )
          .expectExact(CheckHeldBatch);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          source: "stripe",
          before: requestId(5),
          pushed: false,
        });
        expect(story.model.running).toBe(true);
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [checkedAgain("verified", verdict(passed()), 1)],
            next: null,
          }),
        );
        story.expectNone();
        expect(story.model.running).toBe(false);
        expect(story.model.tally).toMatchObject({
          checked: 3,
          verified: 2,
          held: 1,
        });

        const s = yield* HtmlScene.make(CheckHeldSectionNoDeps, props);
        s.click(
          HtmlLocator.role("button", { name: "Check 150 again" }),
        ).expectExact(CheckHeldBatch);
        s.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [
              checkedAgain("verified", verdict(passed()), 1),
              checkedAgain("held", verdict(failures.TimestampOutside)),
            ],
            next: null,
          }),
        );
        s.expect(Locator.attr("data-slot", "checked-held")).toHaveText(
          /Checked 2 again: 1 verified and delivered, 1 still held\.Still held: Signed 10 minutes before it arrived/,
        );
      }),
  );

  it.effect(
    "stops when a batch moves nowhere, and says a failure plainly",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(CheckHeldSectionNoDeps, props);
        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(CheckHeldBatch);
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.SucceededCheckHeldBatch({
            checked: [],
            next: requestId(5),
          }),
        );
        story.expectNone();
        expect(story.model.running).toBe(false);

        story
          .send(CheckHeldSectionMessage.ClickedCheckHeld())
          .expectExact(CheckHeldBatch);
        story.resolve(
          CheckHeldBatch,
          CheckHeldSectionMessage.FailedCheckHeldBatch({
            message: "A secret could not be read: set it again.",
          }),
        );
        expect(story.model).toMatchObject({
          running: false,
          error: "A secret could not be read: set it again.",
        });
      }),
  );
});

describe("Connections: where webhooks go, then sources and destinations", () => {
  const open = () =>
    HtmlScene.make(ConnectionsPageNoDeps, {
      route: AppRoute.Connections({ params }),
      now,
      ingest,
      local: false,
      freshness: "polling",
    });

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
          .loaded("secrets", []);
        s.expect(Locator.attr("data-slot", "unlisted-sources")).toHaveText(
          "And 1 more source webhooks came from in the last day, quieter than these.",
        );
      }),
  );

  it.effect(
    "leads with where each source goes, without addresses, then sources and destinations",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded(
            "sources",
            sources(
              source("github", { verify: "github", mode: "report" }),
              source("stripe", { verify: "stripe", secret: sourceSecret() }),
            ),
          )
          .loaded("secrets", []);
        const headings = ["Where webhooks go", "Sources", "Destinations"];
        for (const name of headings) {
          s.expect(HtmlLocator.role("heading", { name })).toExist();
        }
        // Nothing of the old section at the bottom: the map is it.
        s.expect(
          HtmlLocator.role("heading", { name: "Connections" }),
        ).toHaveCount(1);
        s.expect(Locator.attr("data-route", "stripe")).toHaveText(
          /stripe.*Verifies as Stripe.*billing.*audit/,
        );
        s.expect(Locator.attr("data-route", "github")).toHaveText(
          /Verifies as GitHub, report only/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-route", "stripe"),
            Locator.attr("data-to", "audit"),
          ),
        ).toExist();
        // The addresses are in the rows below, not in the map.
        s.expect(Locator.attr("data-slot", "connections")).toHaveText(
          /^(?![\s\S]*(in\.acme\.test|https:))/,
        );
        s.expect(Locator.text("Incoming")).toExist();
        s.expect(Locator.text("Outgoing")).toExist();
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
          .loaded("secrets", []);
        s.expect(Locator.attr("data-source", "stripe")).toHaveText(
          /Stripe signing secret ending a2ed/,
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "github"),
            Locator.text(
              "No secret yet: every webhook fails, and is delivered anyway",
            ),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "shopify"),
            Locator.text("No secret yet: every webhook is held"),
          ),
        ).toExist();
      }),
  );

  it.effect(
    "names a destination nothing is sent to under the map, and a source sent nowhere in it",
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
          .loaded("secrets", []);
        s.expect(Locator.attr("data-slot", "unconnected")).toHaveText(
          "Nothing is sent to audit: no source is connected to it.",
        );
        s.expect(
          Locator.inside(
            Locator.attr("data-route", "stripe"),
            Locator.attr("data-to", "laptop"),
          ),
        ).toHaveText(/laptop\s*via dh listen/);
      }),
  );

  it.effect(
    "sources and destinations, each source leading to its own screen",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loaded(
            "sources",
            sources(
              source("github", { verify: "github", mode: "report" }),
              source("stripe", {
                verify: "stripe",
                secret: sourceSecret(),
                destinations: ["billing", "audit"],
                counts: { received: 9, verified: 7, failed: 2, held: 2 },
                heldNow: { count: 2, more: false },
              }),
            ),
          )
          .loaded("secrets", []);
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "stripe"),
            HtmlLocator.role("link", { name: "stripe" }),
          ),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/stripe`);
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "stripe"),
            Locator.text("2 held"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "stripe"),
            Locator.text("7 verified"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "github"),
            Locator.text("Report"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-source", "stripe"),
            Locator.text("in.acme.test/in/k3x9/stripe"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-destination", "billing")).toHaveText(
          /Sent from stripe, github, from the cloud\./,
        );
        s.expect(Locator.attr("data-destination", "billing")).toHaveText(
          /A fresh Stripe signature on what stripe verified/,
        );
        s.expect(Locator.text("Routing is read-only here")).toExist();
      }),
  );

  it.effect(
    "a destination's details say what could not be read, never that it is not there",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing())
          .loadFailed(
            "sources",
            new Failure({
              reason: "unreachable",
              message: "Nothing answered.",
            }),
          )
          .loadFailed(
            "secrets",
            new Failure({
              reason: "unreachable",
              message: "Nothing answered.",
            }),
          );
        s.expect(
          Locator.inside(
            Locator.attr("data-destination", "billing"),
            Locator.text("Its sources could not be read just now"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-destination", "billing")).toHaveText(
          /our signature, with this destination's secret/,
        );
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
        s.expect(
          Locator.text("Made the first time a delivery is signed"),
        ).toBeAbsent();
        s.expect(
          Locator.text("Its state could not be read just now"),
        ).toExist();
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
        s.expect(Locator.text("Durablehooks signing secret")).toExist();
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
          /The old one stays in force beside it until 28 Nov, 12:00:00 UTC/,
        );
      }),
  );
});

describe("verify in your code", () => {
  it.effect(
    "shows a snippet per language, naming the variable and never the secret",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(VerifyInCode, {});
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
        // The one delivery that carries none of ours, and still refused.
        s.expect(
          Locator.text("that are not a whole Standard Webhooks set"),
        ).toExist();
        s.expect(Locator.text("refusing any that does not verify")).toExist();
        s.click(HtmlLocator.role("button", { name: "Python" }));
        s.expect(Locator.attr("data-slot", "snippet")).toHaveText(
          /Webhook\(os\.environ\["DURABLEHOOKS_SIGNING_SECRET"\]\)/,
        );
        const story = yield* Story.make(VerifyInCode, {});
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
    });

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
        )
          .loaded("activity", activity({ held: 5 }))
          .loaded("failed", { items: [], next: null });
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "stat"),
            Locator.text("Held"),
          ),
        ).toExist();
        s.expect(Locator.text("3 held now, to check again")).toExist();
        s.expect(Locator.attr("data-slot", "source-alert")).toHaveText(
          /github verifies and has no secret: every webhook from it is held\./,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Set its secret" }),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/github`);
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
        )
          .loaded("activity", activity({ held: 0 }))
          .loaded("failed", { items: [], next: null });
        s.expect(Locator.text("1 held now, to check again")).toExist();
        s.expect(Locator.text("Nothing failed verification")).toBeAbsent();
        // Verification since turned off: the backlog still shows.
        const off = yield* open();
        off
          .loaded(
            "sources",
            sources(source("stripe", { heldNow: { count: 2, more: false } })),
          )
          .loaded("activity", activity({ held: 0 }))
          .loaded("failed", { items: [], next: null });
        off.expect(Locator.text("2 held now, to check again")).toExist();
        // None held, now or in the window: said as that, not as a pass.
        const none = yield* open();
        none
          .loaded(
            "sources",
            sources(
              source("stripe", { verify: "stripe", secret: sourceSecret() }),
            ),
          )
          .loaded("activity", activity({ held: 0 }))
          .loaded("failed", { items: [], next: null });
        none.expect(Locator.text("No webhooks held in this window")).toExist();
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
        )
          .loaded(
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
          )
          .loaded("failed", { items: [], next: null });
        s.expect(Locator.text("Not routed")).toBeAbsent();
        s.expect(Locator.text("4 held")).toExist();
      }),
  );

  it.effect("no figure for held webhooks where nothing verifies", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("sources", sources(source("stripe")))
        .loaded("activity", activity())
        .loaded("failed", { items: [], next: null });
      s.expect(Locator.text("Held")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "source-alert")).toBeAbsent();
    }),
  );
});
